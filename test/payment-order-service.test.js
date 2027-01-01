'use strict';

const assert = require('node:assert/strict');
const { recoverPaymentOrder } = require('../payments/order-service');

const receipt = 'dm_0123456789abcdef0123456789abcdef';
const userId = 42;
const keyId = 'rzp_test_key';

function makePool(payment, onQuery) {
  return {
    async query(sql, params) {
      if (onQuery) return onQuery(sql, params);
      if (sql.includes('SELECT id,provider_order_id')) return { rows: payment ? [payment] : [] };
      if (sql.includes('UPDATE payments SET provider_order_id')) return { rowCount: 1, rows: [] };
      throw new Error('Unexpected query: ' + sql);
    }
  };
}

async function run() {
  let queried = false;
  const invalid = await recoverPaymentOrder({
    pool: makePool(null, async () => { queried = true; return { rows: [] }; }),
    userId, receipt: 'invalid', keyId, keySecret: 'secret'
  });
  assert.equal(invalid.status, 400);
  assert.equal(queried, false);

  const missing = await recoverPaymentOrder({
    pool: makePool(null), userId, receipt, keyId, keySecret: 'secret'
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'PAYMENT_RECOVERY_RECORD_NOT_FOUND');

  const closed = await recoverPaymentOrder({
    pool: makePool({ id: 7, provider_order_id: null, amount_paise: 49900, currency: 'INR', status: 'failed' }),
    userId, receipt, keyId, keySecret: 'secret'
  });
  assert.equal(closed.status, 409);
  assert.equal(closed.body.code, 'PAYMENT_ORDER_NOT_RECOVERABLE');

  const failedWithOrderId = await recoverPaymentOrder({
    pool: makePool({ id: 8, provider_order_id: 'order_closed1', amount_paise: 49900, currency: 'INR', status: 'failed' }),
    userId, receipt, keyId, keySecret: 'secret'
  });
  assert.equal(failedWithOrderId.status, 409);
  assert.equal(failedWithOrderId.body.code, 'PAYMENT_ORDER_NOT_RECOVERABLE');

  const verifiedWithOrderId = await recoverPaymentOrder({
    pool: makePool({ id: 9, provider_order_id: 'order_paid1', amount_paise: 49900, currency: 'INR', status: 'verified' }),
    userId, receipt, keyId, keySecret: 'secret'
  });
  assert.equal(verifiedWithOrderId.status, 200);
  assert.equal(verifiedWithOrderId.body.alreadyVerified, true);
  assert.equal(verifiedWithOrderId.body.orderId, undefined);

  const pending = await recoverPaymentOrder({
    pool: makePool({ id: 7, provider_order_id: null, amount_paise: 49900, currency: 'INR', status: 'pending' }),
    userId, receipt, keyId, keySecret: 'secret',
    fetchImpl: async () => ({ ok: true, json: async () => ({ items: [] }) })
  });
  assert.equal(pending.status, 404);
  assert.equal(pending.body.code, 'PAYMENT_ORDER_NOT_FOUND_YET');

  const recovered = await recoverPaymentOrder({
    pool: makePool({ id: 7, provider_order_id: null, amount_paise: 49900, currency: 'INR', status: 'pending' }),
    userId, receipt, keyId, keySecret: 'secret',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        items: [{
          id: 'order_123abc',
          receipt,
          amount: 49900,
          currency: 'INR',
          notes: { user_id: String(userId) }
        }]
      })
    })
  });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.orderId, 'order_123abc');
  assert.equal(recovered.body.receipt, receipt);

  console.log('Payment order recovery tests passed.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
