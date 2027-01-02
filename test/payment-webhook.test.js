'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  verifyRazorpayWebhookSignature,
  activateCapturedPaymentFromWebhook
} = require('../payments/webhook-service');

const secret = 'sandbox-webhook-test-secret';
const rawBody = '{ "event":"payment.captured", "amount":49900 }';
const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

assert.equal(verifyRazorpayWebhookSignature(rawBody, signature, secret), true);
assert.equal(verifyRazorpayWebhookSignature(rawBody + '\n', signature, secret), false);
assert.equal(verifyRazorpayWebhookSignature(rawBody, signature, ''), false);
assert.equal(verifyRazorpayWebhookSignature(rawBody, 'invalid', secret), false);

function makePool(initialStatus = 'pending', initialPaymentId = null, amount = 49900) {
  const state = {
    status: initialStatus,
    providerPaymentId: initialPaymentId,
    amount,
    currency: 'INR',
    subscriptionInserts: 0,
    released: false
  };
  return {
    state,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] };
          if (sql.includes('SELECT id,user_id') && sql.includes('FROM payments')) {
            return { rows: [{ id: 17, user_id: 9 }] };
          }
          if (sql.includes('SELECT id FROM users')) return { rows: [{ id: 9 }] };
          if (sql.includes('SELECT status,provider_payment_id,amount_paise,currency')) {
            return { rows: [{ status: state.status, provider_payment_id: state.providerPaymentId, amount_paise: state.amount, currency: state.currency }] };
          }
          if (sql.includes("UPDATE payments SET status='verified'")) {
            state.status = 'verified';
            state.providerPaymentId = params[0];
            return { rowCount: 1, rows: [] };
          }
          if (sql.includes('INSERT INTO subscriptions')) {
            state.subscriptionInserts += 1;
            return { rowCount: 1, rows: [] };
          }
          throw new Error('Unexpected SQL in webhook unit test.');
        },
        release() { state.released = true; }
      };
    }
  };
}

const event = {
  event: 'payment.captured',
  payload: {
    payment: { entity: {
      id: 'pay_sandbox123',
      order_id: 'order_sandbox123',
      amount: 49900,
      currency: 'INR',
      status: 'captured',
      captured: true
    } }
  }
};

async function run() {
  const pool = makePool();
  const activated = await activateCapturedPaymentFromWebhook({ pool, event });
  assert.deepEqual(activated, { handled: true, activated: true });
  assert.equal(pool.state.status, 'verified');
  assert.equal(pool.state.providerPaymentId, 'pay_sandbox123');
  assert.equal(pool.state.subscriptionInserts, 1);
  assert.equal(pool.state.released, true);

  // Conflicting order IDs must be rejected before opening a database connection.
  let mismatchConnectCalled = false;
  const inconsistentOrderEvent = structuredClone(event);
  inconsistentOrderEvent.payload.order = { entity: { id: 'order_other123' } };
  const noConnectPool = {
    async connect() {
      mismatchConnectCalled = true;
      throw new Error('Database must not be accessed for inconsistent webhook IDs.');
    }
  };
  const inconsistentOrder = await activateCapturedPaymentFromWebhook({
    pool: noConnectPool,
    event: inconsistentOrderEvent
  });
  assert.deepEqual(inconsistentOrder, { handled: false, reason: 'order_id_mismatch' });
  assert.equal(mismatchConnectCalled, false);

  const duplicatePool = makePool('verified', 'pay_sandbox123');
  const duplicate = await activateCapturedPaymentFromWebhook({ pool: duplicatePool, event });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicatePool.state.subscriptionInserts, 0);

  const mismatchPool = makePool('pending', null, 39900);
  const mismatch = await activateCapturedPaymentFromWebhook({ pool: mismatchPool, event });
  assert.equal(mismatch.reason, 'payment_details_mismatch');
  assert.equal(mismatchPool.state.subscriptionInserts, 0);

  const failedEvent = structuredClone(event);
  failedEvent.payload.payment.entity.status = 'authorized';
  failedEvent.payload.payment.entity.captured = false;
  const notCaptured = await activateCapturedPaymentFromWebhook({ pool: makePool(), event: failedEvent });
  assert.equal(notCaptured.reason, 'invalid_or_uncaptured_payment');

  console.log('Razorpay webhook signature and activation tests passed.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
