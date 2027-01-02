'use strict';

const assert = require('node:assert/strict');
const { processProcessedRefundWebhook } = require('../payments/refund-service');

function makePool() {
  const state = { paymentStatus: 'verified', paymentId: 7, amount: 49900, refunds: new Map(), subscriptionCancelled: false };
  return {
    state,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK')) return { rowCount: 0, rows: [] };
          if (sql.includes('FROM payments')) { state.lookupPaymentId = params[0]; return { rowCount: 1, rows: [{ id: state.paymentId, user_id: 12, amount_paise: state.amount, status: state.paymentStatus }] }; }
          if (sql.includes('INSERT INTO payment_refunds')) {
            if (state.refunds.has(params[1])) return { rowCount: 0, rows: [] };
            state.refunds.set(params[1], { paymentId: state.paymentId, amount: params[2] });
            return { rowCount: 1, rows: [] };
          }
          if (sql.includes('FROM payment_refunds WHERE provider_refund_id')) { const prior = state.refunds.get(params[0]); return { rowCount: prior ? 1 : 0, rows: prior ? [{ payment_id: prior.paymentId, amount_paise: prior.amount }] : [] }; }
          if (sql.includes('SUM(amount_paise)')) return { rowCount: 1, rows: [{ refunded_paise: [...state.refunds.values()].reduce((sum, value) => sum + value.amount, 0) }] };
          if (sql.includes("UPDATE payments SET status='refunded'")) { state.paymentStatus = 'refunded'; return { rowCount: 1, rows: [] }; }
          if (sql.includes("UPDATE subscriptions")) { state.subscriptionCancelled = true; return { rowCount: 1, rows: [] }; }
          throw new Error('Unexpected SQL: ' + sql);
        },
        release() {}
      };
    }
  };
}

async function run() {
  const pool = makePool();
  const event = { event: 'refund.processed', payload: { refund: { entity: {
    id: 'rfnd_123abc', payment_id: 'pay_123abc', amount: 49900, status: 'processed'
  } } } };
  const result = await processProcessedRefundWebhook({ pool, event });
  assert.equal(result.fullyRefunded, true);
  assert.equal(pool.state.paymentStatus, 'refunded');
  assert.equal(pool.state.subscriptionCancelled, true);
  const duplicate = await processProcessedRefundWebhook({ pool, event });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.fullyRefunded, true);
  assert.equal(pool.state.refunds.size, 1);

  const partialPool = makePool();
  const partialEvent = { event: 'refund.processed', payload: { refund: { entity: {
    id: 'rfnd_partial123', payment_id: 'pay_123abc', amount: 10000, status: 'processed'
  } } } };
  const partial = await processProcessedRefundWebhook({ pool: partialPool, event: partialEvent });
  assert.equal(partial.fullyRefunded, false);
  assert.equal(partial.refundedPaise, 10000);
  assert.equal(partialPool.state.paymentStatus, 'verified');
  assert.equal(partialPool.state.subscriptionCancelled, false);
  const secondPartialEvent = { event: 'refund.processed', payload: { refund: { entity: {
    id: 'rfnd_partial456', payment_id: 'pay_123abc', amount: 39900, status: 'processed'
  } } } };
  const cumulative = await processProcessedRefundWebhook({ pool: partialPool, event: secondPartialEvent });
  assert.equal(cumulative.fullyRefunded, true);
  assert.equal(cumulative.refundedPaise, 49900);
  assert.equal(partialPool.state.paymentStatus, 'refunded');
  assert.equal(partialPool.state.subscriptionCancelled, true);
  const duplicatePartial = await processProcessedRefundWebhook({ pool: partialPool, event: secondPartialEvent });
  assert.equal(duplicatePartial.duplicate, true);
  assert.equal(duplicatePartial.fullyRefunded, true);
  assert.equal(partialPool.state.subscriptionCancelled, true);

  const conflictingEvent = { event: 'refund.processed', payload: { refund: { entity: {
    id: 'rfnd_123abc', payment_id: 'pay_123abc', amount: 10000, status: 'processed'
  } } } };
  await assert.rejects(
    () => processProcessedRefundWebhook({ pool, event: conflictingEvent }),
    /conflicting payment details/
  );

  console.log('PASS: processed full and partial refunds are reconciled, full refunds revoke linked Pro, and conflicting duplicate IDs are rejected.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
