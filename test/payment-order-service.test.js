'use strict';

const assert = require('node:assert/strict');
const { createPaymentOrder, recoverPaymentOrder } = require('../payments/order-service');

function reply(status, body) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

(async () => {
  let receipt;
  const calls = [];
  const pool = { async query(sql, params) {
    const q = String(sql).replace(/\\s+/g, ' ').trim();
    calls.push(q);
    if (q.startsWith('INSERT INTO payments')) {
      receipt = params[1];
      return { rows: [{ id: '1' }], rowCount: 1 };
    }
    if (q.startsWith('UPDATE payments SET provider_order_id')) return { rows: [], rowCount: 1 };
    throw new Error('Unexpected SQL: ' + q);
  } };
  const created = await createPaymentOrder({
    pool, userId: '9', keyId: 'rzp_test_key', keySecret: 'test-secret',
    fetchImpl: async (url, options) => {
      assert.equal(calls.length, 1, 'recovery row must be inserted before provider request');
      assert.equal(url, 'https://api.razorpay.com/v1/orders');
      const body = JSON.parse(options.body);
      assert.equal(body.amount, 49900);
      assert.equal(body.currency, 'INR');
      assert.equal(body.receipt, receipt);
      assert.equal(body.notes.user_id, '9');
      return reply(200, { id: 'order_test123', receipt, amount: 49900,
        currency: 'INR', notes: { user_id: '9' } });
    }
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.orderId, 'order_test123');
  assert.match(created.body.receipt, /^dm_[a-f0-9]{32}$/);
  assert.equal(calls.length, 2);

  const ambiguousPool = { async query(sql, params) {
    return { rows: [{ id: '2' }], rowCount: 1 };
  } };
  const ambiguous = await createPaymentOrder({
    pool: ambiguousPool, userId: '9', keyId: 'key', keySecret: 'secret',
    fetchImpl: async () => { throw new Error('timeout'); }
  });
  assert.equal(ambiguous.status, 502);
  assert.equal(ambiguous.body.code, 'PAYMENT_ORDER_PENDING');
  assert.match(ambiguous.body.receipt, /^dm_[a-f0-9]{32}$/);

  const rejectedSql = [];
  const rejectedPool = { async query(sql) {
    rejectedSql.push(String(sql));
    if (String(sql).startsWith('INSERT INTO payments')) return { rows: [{ id: '3' }] };
    return { rows: [], rowCount: 1 };
  } };
  const rejected = await createPaymentOrder({
    pool: rejectedPool, userId: '9', keyId: 'key', keySecret: 'secret',
    fetchImpl: async () => reply(400, { message: 'rejected' })
  });
  assert.equal(rejected.body.code, 'PAYMENT_PROVIDER_REJECTED');
  assert.ok(rejectedSql.some(sql => sql.includes("SET status='failed'")));

  // Provider timeout/conflict/throttling responses are ambiguous. They
  // must retain a receipt and must not mark the local payment as failed.
  for (const status of [408, 409, 425, 429]) {
    const sql = [];
    const pendingPool = { async query(statement) {
      sql.push(String(statement));
      if (String(statement).startsWith('INSERT INTO payments')) {
        return { rows: [{ id: String(status) }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    } };
    const result = await createPaymentOrder({
      pool: pendingPool, userId: '9', keyId: 'key', keySecret: 'secret',
      fetchImpl: async () => reply(status, { error: 'ambiguous provider response' })
    });
    assert.equal(result.status, 502, 'status ' + status);
    assert.equal(result.body.code, 'PAYMENT_ORDER_PENDING', 'status ' + status);
    assert.match(result.body.receipt, /^dm_[a-f0-9]{32}$/, 'status ' + status);
    assert.equal(sql.some(statement => statement.includes("SET status='failed'")), false,
      'ambiguous status ' + status + ' must remain recoverable');
  }

  const recoveryReceipt = 'dm_' + 'a'.repeat(32);
  const recoverySql = [];
  const recoveryPool = { async query(sql, params) {
    const q = String(sql).replace(/\\s+/g, ' ').trim();
    recoverySql.push(q);
    if (q.startsWith('SELECT id,provider_order_id')) return { rows: [{
      id: '4', provider_order_id: null, provider_receipt: recoveryReceipt,
      amount_paise: 49900, currency: 'INR', status: 'pending'
    }] };
    if (q.startsWith('UPDATE payments SET provider_order_id')) return { rows: [], rowCount: 1 };
    throw new Error('Unexpected SQL: ' + q);
  } };
  const recovered = await recoverPaymentOrder({
    pool: recoveryPool, userId: '9', receipt: recoveryReceipt,
    keyId: 'key', keySecret: 'secret',
    fetchImpl: async url => {
      assert.ok(url.includes('/orders?'));
      return reply(200, { items: [{
        id: 'order_recovered4', receipt: recoveryReceipt, amount: 49900,
        currency: 'INR', notes: { user_id: '9' }
      }] });
    }
  });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.recovered, true);
  assert.equal(recovered.body.orderId, 'order_recovered4');
  assert.equal(recoverySql.length, 2);

  console.log('Payment order creation and recovery tests passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
