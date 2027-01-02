'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { validSignature, handleRazorpayWebhook } = require('../payments/webhook-service');

const secret = 'test-webhook-secret';
const event = {
  event: 'payment.captured',
  payload: { payment: { entity: {
    id: 'pay_123abc', order_id: 'order_123abc',
    amount: 49900, currency: 'INR', status: 'captured'
  } } }
};
const rawBody = Buffer.from(JSON.stringify(event));
const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

function makePool({ duplicate = false, alreadyVerified = false, paymentStatus = null, amountPaise = 49900, currency = 'INR' } = {}) {
  const calls = [];
  const client = {
    async query(sql, params) {
      const q = String(sql).replace(/\s+/g, ' ').trim();
      calls.push({ q, params });
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rowCount: null, rows: [] };
      if (q === 'SELECT id FROM users WHERE id=$1 FOR UPDATE') return { rowCount: 1, rows: [{ id: '9' }] };
      if (q.includes('INSERT INTO payment_webhook_events')) {
        return { rowCount: duplicate ? 0 : 1, rows: duplicate ? [] : [{ event_id: 'evt_1' }] };
      }
      if (q.includes('INSERT INTO payment_reconciliation_cases')) {
        return { rowCount: 1, rows: [{ id: '44' }] };
      }
      if (q.startsWith('SELECT p.id,p.user_id FROM payments p')) {
        return { rowCount: 1, rows: [{ id: '7', user_id: '9' }] };
      }
      if (q.includes('FROM payments p JOIN users u')) {
        return { rowCount: 1, rows: [{
          id: '7', user_id: '9', amount_paise: amountPaise, currency,
          status: paymentStatus || (alreadyVerified ? 'verified' : 'pending'), provider_payment_id: (paymentStatus === 'verified' || alreadyVerified) ? 'pay_123abc' : null, email: 'buyer@example.test'
        }] };
      }
      if (q.startsWith('UPDATE payments SET status=')) return { rowCount: 1, rows: [] };
      if (q.includes('INSERT INTO subscriptions')) return { rowCount: 1, rows: [] };
      if (q.includes('INSERT INTO payment_email_outbox')) return { rowCount: 1, rows: [] };
      throw new Error('Unexpected SQL in test: ' + q);
    },
    release() { calls.push({ q: 'RELEASE' }); }
  };
  return { calls, pool: { async connect() { return client; } } };
}

(async () => {
  assert.equal(validSignature(rawBody, signature, secret), true);
  assert.equal(validSignature(rawBody, '0'.repeat(64), secret), false);
  assert.equal(validSignature(rawBody, signature, ''), false);

  const invalid = await handleRazorpayWebhook({
    pool: makePool().pool, rawBody, signature: '0'.repeat(64), secret, eventId: 'evt_1'
  });
  assert.equal(invalid.status, 400);

  const duplicatePool = makePool({ duplicate: true });
  const duplicate = await handleRazorpayWebhook({
    pool: duplicatePool.pool, rawBody, signature, secret, eventId: 'evt_1'
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(duplicatePool.calls.some(x => x.q.includes('UPDATE payments SET status=')), false);

  const normalPool = makePool();
  const normal = await handleRazorpayWebhook({
    pool: normalPool.pool, rawBody, signature, secret, eventId: 'evt_2'
  });
  assert.equal(normal.status, 200);
  assert.equal(normal.body.activated, true);
  assert.equal(normal.body.emailQueued, true);
  const userLockIndex = normalPool.calls.findIndex(x => x.q === 'SELECT id FROM users WHERE id=$1 FOR UPDATE');
  const paymentUpdateIndex = normalPool.calls.findIndex(x => x.q.startsWith('UPDATE payments SET status='));
  const subscriptionIndex = normalPool.calls.findIndex(x => x.q.includes('INSERT INTO subscriptions'));
  assert.ok(userLockIndex >= 0, 'activation must lock the user row');
  assert.ok(paymentUpdateIndex > userLockIndex, 'user lock must be acquired before payment activation');
  assert.ok(subscriptionIndex > userLockIndex, 'user lock must be acquired before subscription expiry calculation');
  assert.equal(normalPool.calls.some(x => x.q.includes('INSERT INTO payment_email_outbox')), true);

  // Webhook must acquire the user lock before taking the payment row lock,
  // matching browser verification and preventing lock-order inversion.
  const ownerReadIndex = normalPool.calls.findIndex(x => x.q.startsWith('SELECT p.id,p.user_id'));
  const paymentLockIndex = normalPool.calls.findIndex(x => x.q.startsWith('SELECT p.id,p.user_id,p.amount_paise'));
  assert.ok(ownerReadIndex >= 0, 'webhook should first read the payment owner without a row lock');
  assert.ok(userLockIndex > ownerReadIndex, 'webhook must lock user after owner lookup');
  assert.ok(paymentLockIndex > userLockIndex, 'webhook must lock payment after user lock');

  // A distinct webhook event for an already-verified payment must not
  // activate another subscription or enqueue another activation email.
  const replayPool = makePool({ alreadyVerified: true });
  const replay = await handleRazorpayWebhook({
    pool: replayPool.pool, rawBody, signature, secret, eventId: 'evt_replayed_payment'
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.alreadyVerified, true);
  assert.equal(replay.body.emailQueued, true);
  assert.equal(replayPool.calls.some(x => x.q.includes('INSERT INTO subscriptions')), true);
  assert.equal(replayPool.calls.some(x => x.q.includes('INSERT INTO payment_email_outbox')), true);

  // A captured payment that matches an old stored price must not activate
  // Pro, even if a delayed event targets a record already marked verified.
  const oldPriceEvent = {
    ...event,
    payload: { payment: { entity: { ...event.payload.payment.entity, amount: 19900 } } }
  };
  const oldPriceBody = Buffer.from(JSON.stringify(oldPriceEvent));
  const oldPriceSignature = crypto.createHmac('sha256', secret).update(oldPriceBody).digest('hex');
  for (const alreadyVerified of [false, true]) {
    const oldPricePool = makePool({ amountPaise: 19900, alreadyVerified });
    const oldPrice = await handleRazorpayWebhook({
      pool: oldPricePool.pool, rawBody: oldPriceBody, signature: oldPriceSignature,
      secret, eventId: alreadyVerified ? 'evt_old_price_verified' : 'evt_old_price_pending'
    });
    assert.equal(oldPrice.status, 200);
    assert.equal(oldPrice.body.activated, false);
    assert.equal(oldPrice.body.manualReviewRequired, true);
    assert.equal(oldPrice.body.reconciliationRecorded, true);
    const reconciliationIndex = oldPricePool.calls.findIndex(x => x.q.includes('INSERT INTO payment_reconciliation_cases'));
    const commitIndex = oldPricePool.calls.findIndex(x => x.q === 'COMMIT');
    assert.ok(reconciliationIndex >= 0, 'stale-price payment must create a durable reconciliation case');
    assert.ok(commitIndex > reconciliationIndex, 'reconciliation case must commit before webhook acknowledgement');
    const reconciliationParams = oldPricePool.calls[reconciliationIndex].params;
    assert.equal(reconciliationParams[0], alreadyVerified ? 'evt_old_price_verified' : 'evt_old_price_pending');
    assert.equal(reconciliationParams[9], 49900, 'current expected price must be recorded');
    assert.equal(reconciliationParams[11], 'stored_price_superseded');
    assert.equal(oldPrice.body.code, 'PAYMENT_PRICE_REQUIRES_RECONCILIATION');
    assert.ok(oldPricePool.calls.some(x => x.q === 'COMMIT'));
    assert.equal(oldPricePool.calls.some(x => x.q.startsWith('UPDATE payments SET status=')), false);
    assert.equal(oldPricePool.calls.some(x => x.q.includes('INSERT INTO subscriptions')), false);
    assert.equal(oldPricePool.calls.some(x => x.q.includes('INSERT INTO payment_email_outbox')), false);
  }
  // Historical failed/refunded payment rows must still be durably recorded for manual review.
  for (const paymentStatus of ['failed', 'refunded']) {
    const historicalPool = makePool({ paymentStatus, amountPaise: 19900 });
    const historical = await handleRazorpayWebhook({
      pool: historicalPool.pool, rawBody: oldPriceBody, signature: oldPriceSignature,
      secret, eventId: 'evt_old_price_' + paymentStatus
    });
    assert.equal(historical.status, 200);
    assert.equal(historical.body.manualReviewRequired, true);
    assert.equal(historical.body.reconciliationRecorded, true);
    const insert = historicalPool.calls.find(x => x.q.includes('INSERT INTO payment_reconciliation_cases'));
    assert.ok(insert, 'historical ' + paymentStatus + ' payment must be recorded');
    assert.equal(insert.params[10], paymentStatus);
    assert.ok(historicalPool.calls.some(x => x.q === 'COMMIT'));
    assert.equal(historicalPool.calls.some(x => x.q.includes('INSERT INTO subscriptions')), false);
    assert.equal(historicalPool.calls.some(x => x.q.includes('UPDATE payments SET status=')), false);
  }
  console.log('PASS: Superseded-price webhook payments never trigger subscription activation');


  const mismatchEvent = {
    ...event,
    payload: { payment: { entity: { ...event.payload.payment.entity, amount: 100 } } }
  };
  const mismatchBody = Buffer.from(JSON.stringify(mismatchEvent));
  const mismatchSignature = crypto.createHmac('sha256', secret).update(mismatchBody).digest('hex');
  const mismatchPool = makePool();
  const mismatch = await handleRazorpayWebhook({
    pool: mismatchPool.pool, rawBody: mismatchBody, signature: mismatchSignature,
    secret, eventId: 'evt_mismatch'
  });
  assert.equal(mismatch.status, 409);
  assert.ok(mismatchPool.calls.some(x => x.q === 'ROLLBACK'));
  assert.equal(mismatchPool.calls.some(x => x.q.startsWith('UPDATE payments SET status=')), false);

  // Cumulative refunds must never exceed the captured payment amount.
  function makeRefundPool(refundedTotal) {
    const calls = [];
    const client = {
      async query(sql, params = []) {
        const q = String(sql).replace(/\s+/g, ' ').trim();
        calls.push({ q, params });
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q)) return { rowCount: null, rows: [] };
        if (q.includes('INSERT INTO payment_webhook_events')) return { rowCount: 1, rows: [{ event_id: params[0] }] };
        if (q.startsWith('SELECT p.id,p.user_id FROM payments p')) {
          return { rowCount: 1, rows: [{ id: '7', user_id: '9' }] };
        }
        if (q === 'SELECT id FROM users WHERE id=$1 FOR UPDATE') return { rowCount: 1, rows: [{ id: '9' }] };
        if (q.startsWith('SELECT p.id,p.user_id,p.amount_paise')) {
          return { rowCount: 1, rows: [{
            id: '7', user_id: '9', amount_paise: 49900, currency: 'INR',
            status: 'verified', provider_payment_id: 'pay_123abc',
            provider_order_id: 'order_123abc', email: 'buyer@example.test'
          }] };
        }
        if (q.includes('INSERT INTO payment_refunds')) return { rowCount: 1, rows: [{ refund_id: 'rfnd_123abc' }] };
        if (q.includes('SELECT COALESCE(SUM(amount_paise),0) AS refunded_paise')) {
          return { rowCount: 1, rows: [{ refunded_paise: String(refundedTotal) }] };
        }
        if (q.startsWith("UPDATE payments SET status='refunded'")) return { rowCount: 1, rows: [] };
        if (q.startsWith('UPDATE subscriptions SET status=') && q.includes("status='cancelled'")) {
          return { rowCount: 1, rows: [] };
        }
        throw new Error('Unexpected refund test SQL: ' + q);
      },
      release() {}
    };
    return { calls, pool: { async connect() { return client; } } };
  }

  async function sendRefund(pool, amount, eventId) {
    const refundEvent = {
      event: 'refund.processed',
      payload: { refund: { entity: {
        id: 'rfnd_123abc', payment_id: 'pay_123abc',
        amount, currency: 'INR', status: 'processed'
      } } }
    };
    const body = Buffer.from(JSON.stringify(refundEvent));
    const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
    return handleRazorpayWebhook({
      pool, rawBody: body, signature: sig, secret, eventId
    });
  }

  const excessiveRefundPool = makeRefundPool(50000);
  const excessiveRefund = await sendRefund(excessiveRefundPool.pool, 50000, 'evt_refund_excess');
  assert.equal(excessiveRefund.status, 409);
  assert.ok(excessiveRefundPool.calls.some(x => x.q === 'ROLLBACK'));
  assert.equal(excessiveRefundPool.calls.some(x => x.q.startsWith("UPDATE payments SET status='refunded'")), false);

  const fullRefundPool = makeRefundPool(49900);
  const fullRefund = await sendRefund(fullRefundPool.pool, 49900, 'evt_refund_full');
  assert.equal(fullRefund.status, 200);
  assert.equal(fullRefund.body.fullyRefunded, true);
  assert.ok(fullRefundPool.calls.some(x => x.q.startsWith("UPDATE payments SET status='refunded'")));
  console.log('PASS: Refund lifecycle rejects cumulative over-refunds and marks exact full refunds');

  // Malformed lifecycle identifiers are rejected before any database connection.
  let malformedConnects = 0;
  const malformedPool = { async connect() { malformedConnects++; throw new Error('must not connect'); } };
  const malformedDisputeEvent = {
    event: 'payment.dispute.created',
    payload: { dispute: { entity: { id: 'invalid', payment_id: 'pay_123abc' } } }
  };
  const malformedDisputeBody = Buffer.from(JSON.stringify(malformedDisputeEvent));
  const malformedDisputeSig = crypto.createHmac('sha256', secret).update(malformedDisputeBody).digest('hex');
  const malformedDispute = await handleRazorpayWebhook({
    pool: malformedPool, rawBody: malformedDisputeBody,
    signature: malformedDisputeSig, secret, eventId: 'evt_bad_dispute'
  });
  assert.equal(malformedDispute.status, 400);
  assert.equal(malformedConnects, 0);
  console.log('PASS: Malformed dispute identifiers are rejected before database access');

  console.log('Payment webhook signature, duplicate-event and activation tests passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
