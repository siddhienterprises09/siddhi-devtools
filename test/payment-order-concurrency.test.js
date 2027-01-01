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
  await pool.query('DROP TABLE IF EXISTS payments');
  await pool.query(`CREATE TABLE payments (
    id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'razorpay', provider_receipt TEXT,
    provider_order_id TEXT, provider_payment_id TEXT,
    amount_paise BIGINT NOT NULL, currency TEXT NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

async function concurrentCreate() {
  const started = deferred();
  const releasePost = deferred();
  let posts = 0;
  const first = createPaymentOrder({
    pool, userId: 501, keyId, keySecret,
    fetchImpl: async url => {
      assert.equal(url, 'https://api.razorpay.com/v1/orders');
      posts++;
      started.resolve();
      await releasePost.promise;
      const payload = JSON.parse(arguments[1]?.body || '{}');
      return { ok: true, status: 200, json: async () => ({
        id: 'order_concurrent501', receipt: payload.receipt, amount: payload.amount,
        currency: payload.currency, notes: payload.notes
      }) };
    }
  });
  await started.promise;
  const second = await createPaymentOrder({
    pool, userId: 501, keyId, keySecret,
    fetchImpl: async url => {
      assert.match(url, /\/orders\?/);
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    }
  });
  assert.equal(second.status, 404);
  releasePost.resolve();
  assert.equal((await first).status, 200);
  assert.equal(posts, 1);
  const rows = await pool.query('SELECT * FROM payments WHERE user_id=501');
  assert.equal(rows.rowCount, 1);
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

async function run() {
  try {
    await setup();
    await concurrentCreate();
    await recoveryRace();
    await timeoutAndDelayedVisibility();
    console.log('PASS: independent PostgreSQL connections, concurrent order creation, recovery race, ambiguous timeout and delayed provider visibility.');
  } finally {
    await pool.end();
  }
}
if (!process.env.PAYMENT_TEST_DATABASE_URL) throw new Error('PAYMENT_TEST_DATABASE_URL is required.');
run().catch(error => { console.error(error); process.exitCode = 1; });
