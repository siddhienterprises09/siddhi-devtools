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

function makePool({ duplicate = false } = {}) {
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
      if (q.includes('FROM payments p JOIN users u')) {
        return { rowCount: 1, rows: [{
          id: '7', user_id: '9', amount_paise: 49900, currency: 'INR',
          status: 'pending', provider_payment_id: null, email: 'buyer@example.test'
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
  assert.equal(normalPool.calls.some(x => x.q.includes('INSERT INTO subscriptions')), true);
  assert.equal(normalPool.calls.some(x => x.q.includes('INSERT INTO payment_email_outbox')), true);

  console.log('Payment webhook signature, duplicate-event and activation tests passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
