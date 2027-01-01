'use strict';

const assert = require('node:assert/strict');
const { recoverPaymentOrder } = require('../payments/order-service');

const receipt = 'dm_0123456789abcdef0123456789abcdef';
const userId = 42;
const keyId = 'rzp_test_key';

function makePool(payment, onQuery) {
  async function query(sql, params) {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (onQuery) return onQuery(sql, params);
    if (sql.includes('SELECT id,provider_order_id')) return { rows: payment ? [payment] : [] };
    if (sql.includes('UPDATE payments SET provider_order_id')) return { rowCount: 1, rows: [] };
    if (sql.includes('SELECT status,provider_order_id')) {
      return { rows: payment ? [{ status: payment.status, provider_order_id: payment.provider_order_id }] : [] };
    }
    throw new Error('Unexpected query: ' + sql);
  }
  return {
    query,
    async connect() {
      return {
        query,
        release() {}
      };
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

  let staleRecoveryProviderCalls = 0;
  const staleRecovery = await recoverPaymentOrder({
    pool: makePool({ id: 70, provider_order_id: 'order_oldprice', amount_paise: 39900, currency: 'INR', status: 'pending' }),
    userId, receipt, keyId, keySecret: 'secret',
    fetchImpl: async () => { staleRecoveryProviderCalls++; throw new Error('Provider must not be called'); }
  });
  assert.equal(staleRecovery.status, 409);
  assert.equal(staleRecovery.body.code, 'PAYMENT_ORDER_PRICE_CHANGED');
  assert.equal(staleRecoveryProviderCalls, 0);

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

  // A second create-order request must reuse the existing pending receipt
  // rather than issuing another provider POST.
  const { createPaymentOrder } = require('../payments/order-service');
  let providerCalls = 0;
  let insertedRecords = 0;
  const pendingReceipt = 'dm_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const pendingPool = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
          if (sql.includes('SELECT id,provider_receipt')) {
            return { rows: [{ id: 77, provider_receipt: pendingReceipt, amount_paise: 49900, currency: 'INR' }] };
          }
          if (sql.includes('SELECT id,provider_order_id,provider_receipt')) {
            return { rows: [{
              id: 77,
              provider_order_id: null,
              provider_receipt: pendingReceipt,
              amount_paise: 49900,
              currency: 'INR',
              status: 'pending'
            }] };
          }
          if (sql.includes('INSERT INTO payments')) {
            insertedRecords++;
            return { rows: [{ id: 78 }] };
          }
          throw new Error('Unexpected transaction query: ' + sql);
        },
        release() {}
      };
    },
    async query(sql) {
      if (sql.includes('SELECT id,provider_order_id')) {
        return { rows: [{
          id: 77,
          provider_order_id: null,
          provider_receipt: pendingReceipt,
          amount_paise: 49900,
          currency: 'INR',
          status: 'pending'
        }] };
      }
      throw new Error('Unexpected pool query: ' + sql);
    }
  };
  const reused = await createPaymentOrder({
    pool: pendingPool, userId, keyId, keySecret: 'secret',
    fetchImpl: async url => {
      providerCalls++;
      assert.match(url, /\/orders\?/);
      return { ok: true, json: async () => ({ items: [] }) };
    }
  });
  assert.equal(reused.status, 404);
  assert.equal(reused.body.code, 'PAYMENT_ORDER_NOT_FOUND_YET');
  assert.equal(providerCalls, 1);
  assert.equal(insertedRecords, 0);

  // Existing pending records from an older price must not be reused.
  const stalePricePool = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
          if (sql.includes('SELECT id,provider_receipt')) {
            return { rows: [{ id: 79, provider_receipt: pendingReceipt, amount_paise: 39900, currency: 'INR' }] };
          }
          throw new Error('Unexpected transaction query: ' + sql);
        },
        release() {}
      };
    },
    async query() {
      throw new Error('Stale pending price must be rejected before provider lookup.');
    }
  };
  const stalePrice = await createPaymentOrder({
    pool: stalePricePool, userId, keyId, keySecret: 'secret',
    fetchImpl: async () => { throw new Error('Provider must not be called'); }
  });
  assert.equal(stalePrice.status, 409);
  assert.equal(stalePrice.body.code, 'PAYMENT_ORDER_PRICE_CHANGED');

  const multipleMatches = await recoverPaymentOrder({
    pool: makePool({ id: 10, provider_order_id: null, amount_paise: 49900, currency: 'INR', status: 'pending' }),
    userId, receipt, keyId, keySecret: 'secret',
    fetchImpl: async () => ({ ok: true, json: async () => ({ items: [
      { id: 'order_111aaa', receipt },
      { id: 'order_222bbb', receipt }
    ] }) })
  });
  assert.equal(multipleMatches.status, 409);
  assert.match(multipleMatches.body.error, /Multiple provider orders/);

  const mismatchedProviderOrder = await recoverPaymentOrder({
    pool: makePool({ id: 11, provider_order_id: null, amount_paise: 49900, currency: 'INR', status: 'pending' }),
    userId, receipt, keyId, keySecret: 'secret',
    fetchImpl: async () => ({ ok: true, json: async () => ({ items: [{
      id: 'order_wrong1',
      receipt,
      amount: 50000,
      currency: 'INR',
      notes: { user_id: String(userId + 1) }
    }] }) })
  });
  assert.equal(mismatchedProviderOrder.status, 409);

  const recoveryPersistenceFailure = await recoverPaymentOrder({
    pool: makePool(
      { id: 12, provider_order_id: null, amount_paise: 49900, currency: 'INR', status: 'pending' },
      async sql => {
        if (sql.includes('SELECT id,provider_order_id')) return { rows: [{
          id: 12, provider_order_id: null, amount_paise: 49900, currency: 'INR', status: 'pending'
        }] };
        if (sql.includes('UPDATE payments SET provider_order_id')) throw new Error('database unavailable');
        throw new Error('Unexpected query: ' + sql);
      }
    ),
    userId, receipt, keyId, keySecret: 'secret',
    fetchImpl: async () => ({ ok: true, json: async () => ({ items: [{
      id: 'order_persist1',
      receipt,
      amount: 49900,
      currency: 'INR',
      notes: { user_id: String(userId) }
    }] }) })
  });
  assert.equal(recoveryPersistenceFailure.status, 503);
  assert.equal(recoveryPersistenceFailure.body.code, 'PAYMENT_RECOVERY_PERSISTENCE_UNAVAILABLE');
  assert.equal(recoveryPersistenceFailure.body.receipt, receipt);

  // Ambiguous provider HTTP responses must preserve the pending receipt.
  async function createResponseCase(status) {
    let paymentStatus = 'pending';
    let savedReceipt;
    const createPool = {
      async connect() {
        return {
          async query(sql, params) {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
            if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql.includes('SELECT id,provider_receipt')) return { rows: [] };
            if (sql.includes('INSERT INTO payments')) {
              savedReceipt = params[1];
              return { rows: [{ id: 901 }] };
            }
            throw new Error('Unexpected create transaction query: ' + sql);
          },
          release() {}
        };
      },
      async query(sql) {
        if (sql.includes("UPDATE payments SET status='failed'")) {
          paymentStatus = 'failed';
          return { rowCount: 1 };
        }
        throw new Error('Unexpected create pool query: ' + sql);
      }
    };
    const result = await createPaymentOrder({
      pool: createPool, userId: 901, keyId, keySecret: 'secret',
      fetchImpl: async () => ({
        ok: false, status,
        json: async () => ({ error: { description: 'simulated provider response' } })
      })
    });
    return { result, paymentStatus, savedReceipt };
  }

  const ambiguousTimeout = await createResponseCase(408);
  assert.equal(ambiguousTimeout.result.status, 502);
  assert.equal(ambiguousTimeout.result.body.code, 'PAYMENT_ORDER_PENDING');
  assert.equal(ambiguousTimeout.result.body.receipt, ambiguousTimeout.savedReceipt);
  assert.equal(ambiguousTimeout.paymentStatus, 'pending');

  const definitiveRejection = await createResponseCase(400);
  assert.equal(definitiveRejection.result.body.code, 'PAYMENT_PROVIDER_REJECTED');
  assert.equal(definitiveRejection.result.body.receipt, undefined);
  assert.equal(definitiveRejection.paymentStatus, 'failed');

  console.log('Payment order recovery tests passed.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
