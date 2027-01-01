'use strict';

const assert = require('node:assert/strict');
const { Pool } = require('pg');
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
  const databaseUrl = new URL(process.env.PAYMENT_TEST_DATABASE_URL);
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  // Reject node-postgres host overrides and verify the effective server.
  if (
    !allowedHosts.has(databaseUrl.hostname) ||
    databaseUrl.searchParams.has('host') ||
    databaseUrl.searchParams.has('hostaddr') ||
    databaseUrl.username !== 'devmate' ||
    databaseUrl.port !== '5432'
  ) {
    throw new Error('Refusing destructive payment test setup: only the approved local devmate:5432 connection is permitted.');
  }
  const database = await pool.query(
    'SELECT current_database() AS name, inet_server_addr()::text AS address, inet_server_port() AS port, current_user AS role'
  );
  const server = database.rows[0];
  const address = server?.address;
  const isLocalTestServerAddress = address => {
        if (address === '::1') return true;
        const octets = (address || '').split('.').map(Number);
        if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
          return false;
        }
        const [first, second] = octets;
        return first === 127 ||
          first === 10 ||
          (first === 192 && second === 168) ||
          (first === 172 && second >= 16 && second <= 31);
      };
  if (
    !isLocalTestServerAddress(address) ||
    server?.name !== expectedDatabase ||
    !/_tests?$/i.test(expectedDatabase) ||
    Number(server?.port) !== 5432 ||
    server?.role !== 'devmate'
  ) {
    throw new Error('Refusing to drop payments table: connected PostgreSQL server must be loopback, disposable, port 5432, and role devmate.');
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


async function concurrentTimeoutAndDelayedVisibility() {
  const postStarted = deferred();
  const releasePost = deferred();
  let posts = 0;
  let lookups = 0;
  const first = createPaymentOrder({
    pool, userId: 504, keyId, keySecret,
    fetchImpl: async url => {
      assert.equal(url, 'https://api.razorpay.com/v1/orders');
      posts++;
      postStarted.resolve();
      await releasePost.promise;
      throw new Error('simulated timeout after provider accepted request');
    }
  });

  await postStarted.promise;
  const concurrentRecovery = createPaymentOrder({
    pool, userId: 504, keyId, keySecret,
    fetchImpl: async url => {
      assert.match(url, /\/orders\?/);
      lookups++;
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    }
  });
  const earlyRecovery = await concurrentRecovery;
  assert.equal(earlyRecovery.status, 404);
  assert.equal(earlyRecovery.body.code, 'PAYMENT_ORDER_NOT_FOUND_YET');
  assert.equal(lookups, 1);

  releasePost.resolve();
  const timedOutCreation = await first;
  assert.equal(timedOutCreation.status, 502);
  assert.equal(timedOutCreation.body.code, 'PAYMENT_ORDER_PENDING');

  const delayedRecovery = await recoverPaymentOrder({
    pool, userId: 504, receipt: timedOutCreation.body.receipt, keyId, keySecret,
    fetchImpl: async url => {
      assert.match(url, /\/orders\?/);
      lookups++;
      return { ok: true, status: 200, json: async () => ({ items: [{
        id: 'order_concurrentdelayed504',
        receipt: timedOutCreation.body.receipt,
        amount: 49900,
        currency: 'INR',
        notes: { user_id: '504' }
      }] }) };
    }
  });
  assert.equal(delayedRecovery.status, 200);
  assert.equal(delayedRecovery.body.orderId, 'order_concurrentdelayed504');
  assert.equal(posts, 1);
  assert.equal(lookups, 2);
  const rows = await pool.query(
    'SELECT status,provider_order_id FROM payments WHERE user_id=504'
  );
  assert.equal(rows.rowCount, 1);
  assert.equal(rows.rows[0].status, 'pending');
  assert.equal(rows.rows[0].provider_order_id, 'order_concurrentdelayed504');
}


async function run() {
  try {
    await setup();
    await concurrentCreate();
    await recoveryRace();
    await timeoutAndDelayedVisibility();
    await concurrentTimeoutAndDelayedVisibility();
    console.log('PASS: PostgreSQL concurrency, recovery, delayed visibility, concurrent timeout recovery and stale-price verification route tests.');
  } finally {
    await pool.end();
  }
}
if (!process.env.PAYMENT_TEST_DATABASE_URL) throw new Error('PAYMENT_TEST_DATABASE_URL is required.');
run().catch(error => { console.error(error); process.exitCode = 1; });
