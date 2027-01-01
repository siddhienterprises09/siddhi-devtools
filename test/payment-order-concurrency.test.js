'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const auth = require('../auth');
const { createPaymentOrder, recoverPaymentOrder } = require('../payments/order-service');

const pool = new Pool({ connectionString: process.env.PAYMENT_TEST_DATABASE_URL, max: 8 });
const keyId = 'rzp_test_ci';
const keySecret = 'ci-only-secret';
const receiptFor = id => 'dm_' + id.toString(16).padStart(32, '0');
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

async function setup() {
  if (process.env.PAYMENT_TEST_ALLOW_DESTRUCTIVE !== '1') {
    throw new Error('Refusing destructive payment test setup without PAYMENT_TEST_ALLOW_DESTRUCTIVE=1.');
  }
  const expectedDatabase = process.env.PAYMENT_TEST_EXPECTED_DATABASE;
  if (!expectedDatabase || !/^[a-z0-9_]+$/i.test(expectedDatabase)) {
    throw new Error('PAYMENT_TEST_EXPECTED_DATABASE must name the disposable test database.');
  }
  const database = await pool.query('SELECT current_database() AS name');
  if (database.rows[0]?.name !== expectedDatabase || !/_tests?$/i.test(expectedDatabase)) {
    throw new Error('Refusing to drop payments table: connected database name does not match the expected disposable test database.');
  }
  await pool.query('DROP TABLE IF EXISTS payments');
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user'
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS sessions (
    id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS subscriptions (
    id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL,
    plan TEXT NOT NULL, status TEXT NOT NULL,
    starts_at TIMESTAMPTZ, expires_at TIMESTAMPTZ
  )`);
  await pool.query(`CREATE TABLE payments (
    id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'razorpay', provider_receipt TEXT,
    provider_order_id TEXT, provider_payment_id TEXT,
    amount_paise BIGINT NOT NULL, currency TEXT NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

async function concurrentCreate() {
  const firstPostStarted = deferred();
  const releaseProviderPost = deferred();
  const recoveryLookupStarted = deferred();
  const releaseRecoveryLookup = deferred();
  const bothTransactionsEntered = deferred();
  let lockAttempts = 0;
  let posts = 0;
  const observedPool = {
    query: pool.query.bind(pool),
    async connect() {
      const client = await pool.connect();
      return {
        query(sql, ...args) {
          if (String(sql).includes('pg_advisory_xact_lock')) {
            lockAttempts++;
            if (lockAttempts === 2) bothTransactionsEntered.resolve();
          }
          return client.query(sql, ...args);
        },
        release() { client.release(); }
      };
    }
  };

  const first = createPaymentOrder({
    pool: observedPool, userId: 501, keyId, keySecret,
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.razorpay.com/v1/orders');
      posts++;
      firstPostStarted.resolve();
      await releaseProviderPost.promise;
      const payload = JSON.parse(options.body);
      return { ok: true, status: 200, json: async () => ({
        id: 'order_concurrent501', receipt: payload.receipt, amount: payload.amount,
        currency: payload.currency, notes: payload.notes
      }) };
    }
  });

  const second = createPaymentOrder({
    pool: observedPool, userId: 501, keyId, keySecret,
    fetchImpl: async url => {
      assert.match(url, /\/orders\?/);
      recoveryLookupStarted.resolve();
      await releaseRecoveryLookup.promise;
      const row = await pool.query(
        'SELECT provider_receipt FROM payments WHERE user_id=501 AND status=\'pending\' LIMIT 1'
      );
      const receipt = row.rows[0]?.provider_receipt;
      return { ok: true, status: 200, json: async () => ({ items: [{
        id: 'order_concurrent501', receipt, amount: 49900, currency: 'INR',
        notes: { user_id: '501' }
      }] }) };
    }
  });

  await Promise.all([firstPostStarted.promise, bothTransactionsEntered.promise]);
  // The first request must finish its provider POST before the second can
  // acquire the advisory lock and begin provider recovery.
  releaseProviderPost.resolve();
  const firstResult = await first;
  await recoveryLookupStarted.promise;
  releaseRecoveryLookup.resolve();
  const secondResult = await second;
  const results = [firstResult, secondResult];
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  assert.equal(posts, 1);
  assert.equal(results[0].body.orderId, 'order_concurrent501');
  assert.equal(results[1].body.orderId, 'order_concurrent501');
  const rows = await pool.query('SELECT * FROM payments WHERE user_id=501');
  assert.equal(rows.rowCount, 1);
  assert.equal(lockAttempts, 2);
}

async function recoveryRace() {
  const receipt = receiptFor(502);
  await pool.query("INSERT INTO payments (user_id,provider_receipt,amount_paise) VALUES (502,$1,49900)", [receipt]);
  const lookupStarted = deferred();
  const releaseLookup = deferred();
  const recovery = recoverPaymentOrder({
    pool, userId: 502, receipt, keyId, keySecret,
    fetchImpl: async () => {
      lookupStarted.resolve();
      await releaseLookup.promise;
      return { ok: true, status: 200, json: async () => ({ items: [{
        id: 'order_race502', receipt, amount: 49900, currency: 'INR',
        notes: { user_id: '502' }
      }] }) };
    }
  });
  await lookupStarted.promise;
  await pool.query("UPDATE payments SET status='verified' WHERE user_id=502");
  releaseLookup.resolve();
  const result = await recovery;
  assert.equal(result.status, 200);
  assert.equal(result.body.alreadyVerified, true);
  assert.equal(result.body.orderId, undefined);
}

async function timeoutAndDelayedVisibility() {
  let posts = 0;
  const result = await createPaymentOrder({
    pool, userId: 503, keyId, keySecret,
    fetchImpl: async () => {
      posts++;
      throw new Error('simulated timeout after provider accepted request');
    }
  });
  assert.equal(result.status, 502);
  assert.equal(result.body.code, 'PAYMENT_ORDER_PENDING');
  const firstLookup = await recoverPaymentOrder({
    pool, userId: 503, receipt: result.body.receipt, keyId, keySecret,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })
  });
  assert.equal(firstLookup.status, 404);
  const laterLookup = await recoverPaymentOrder({
    pool, userId: 503, receipt: result.body.receipt, keyId, keySecret,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ items: [{
      id: 'order_delayed503', receipt: result.body.receipt, amount: 49900,
      currency: 'INR', notes: { user_id: '503' }
    }] }) })
  });
  assert.equal(laterLookup.status, 200);
  assert.equal(laterLookup.body.orderId, 'order_delayed503');
  assert.equal(posts, 1);
}


async function stalePriceVerificationRoute() {
  const port = 3221;
  const accessKey = 'c'.repeat(64);
  const keyId = 'rzp_test_route';
  const keySecret = 'route-ci-only-secret';
  const child = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      DATABASE_URL: process.env.PAYMENT_TEST_DATABASE_URL,
      PORT: String(port),
      HOST: '127.0.0.1',
      DEVMATE_ACCESS_KEY: accessKey,
      RAZORPAY_KEY_ID: keyId,
      RAZORPAY_KEY_SECRET: keySecret
    },
    stdio: 'ignore'
  });

  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) throw new Error('Payment verification test server exited during startup.');
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (response.ok) { ready = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.equal(ready, true, 'Payment verification test server did not become ready.');

    const email = 'payment-route-' + crypto.randomUUID() + '@example.invalid';
    const registered = await auth.register(pool, email, 'test-password-long-enough');
    assert.equal(registered.status, 201);
    const userId = registered.user.id;
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    await pool.query(
      'INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,NOW()+INTERVAL \'1 day\')',
      [userId, tokenHash]
    );

    const orderId = 'order_staleprice501';
    const paymentId = 'pay_staleprice501';
    const signature = crypto.createHmac('sha256', keySecret)
      .update(orderId + '|' + paymentId).digest('hex');
    await pool.query(
      `INSERT INTO payments
       (user_id,provider,provider_order_id,amount_paise,currency,status)
       VALUES ($1,'razorpay',$2,39900,'INR','pending')`,
      [userId, orderId]
    );

    const response = await fetch(`http://127.0.0.1:${port}/api/payments/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': `http://127.0.0.1:${port}`,
        'Cookie': 'devmate_session=' + token
      },
      body: JSON.stringify({ orderId, paymentId, signature })
    });
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.code, 'PAYMENT_ORDER_PRICE_CHANGED');
    const payment = await pool.query(
      'SELECT status,provider_payment_id FROM payments WHERE provider_order_id=$1',
      [orderId]
    );
    assert.equal(payment.rows[0].status, 'pending');
    assert.equal(payment.rows[0].provider_payment_id, null);
    const subscriptions = await pool.query(
      "SELECT COUNT(*)::int AS count FROM subscriptions WHERE user_id=$1 AND plan='pro' AND status='active'",
      [userId]
    );
    assert.equal(subscriptions.rows[0].count, 0);
    console.log('PASS: stale-price verification route rejects before provider lookup and does not activate Pro.');
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

async function run() {
  try {
    await setup();
    await concurrentCreate();
    await recoveryRace();
    await timeoutAndDelayedVisibility();
    await stalePriceVerificationRoute();
    console.log('PASS: PostgreSQL concurrency, recovery, delayed visibility and stale-price verification route tests.');
  } finally {
    await pool.end();
  }
}
if (!process.env.PAYMENT_TEST_DATABASE_URL) throw new Error('PAYMENT_TEST_DATABASE_URL is required.');
run().catch(error => { console.error(error); process.exitCode = 1; });
