'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertPaymentTestDatabase } = require('./payment-test-database-guard');

const databaseUrl = process.env.PAYMENT_WEBHOOK_TEST_DATABASE_URL;
const expectedDatabase = process.env.PAYMENT_WEBHOOK_TEST_EXPECTED_DATABASE;
if (!databaseUrl || !expectedDatabase) {
  throw new Error('Dedicated payment webhook test database settings are required.');
}

const pool = new Pool({ connectionString: databaseUrl, max: 2 });
const port = 3240;
const baseUrl = 'http://127.0.0.1:' + port;
const webhookSecret = 'webhook-route-test-only-secret';
const accessKey = 'd'.repeat(64);
let child;
let serverOutput = '';

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) {
      throw new Error('Webhook test server exited before becoming ready. Output: ' + serverOutput);
    }
    try {
      const response = await fetch(baseUrl + '/api/health');
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Payment webhook test server did not become ready.');
}

function sign(rawBody) {
  return crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
}

async function postWebhook(rawBody, signature) {
  return fetch(baseUrl + '/api/payments/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-razorpay-signature': signature
    },
    body: rawBody
  });
}

async function run() {
  try {
    await assertPaymentTestDatabase({
      pool,
      connectionString: databaseUrl,
      expectedDatabase,
      allowDestructive: process.env.PAYMENT_WEBHOOK_TEST_ALLOW_SCHEMA,
      label: 'payment webhook route schema test'
    });

    const schema = fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
    await pool.query(schema);

    child = spawn(process.execPath, ['server.js'], {
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DATABASE_URL: databaseUrl,
        PGSSLMODE: 'disable',
        HOST: '127.0.0.1',
        PORT: String(port),
        DEVMATE_ACCESS_KEY: accessKey,
        RAZORPAY_WEBHOOK_SECRET: webhookSecret
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', chunk => { serverOutput += chunk.toString(); });
    child.stderr.on('data', chunk => { serverOutput += chunk.toString(); });
    await waitForServer();

    const user = await pool.query(
      "INSERT INTO users (email,password_hash) VALUES ($1,'test-hash') RETURNING id",
      ['payment-webhook-' + Date.now() + '@example.invalid']
    );
    const userId = user.rows[0].id;
    const orderId = 'order_webhookroute001';
    const paymentId = 'pay_webhookroute001';
    const inserted = await pool.query(
      `INSERT INTO payments (user_id,provider,provider_order_id,amount_paise,currency,status)
       VALUES ($1,'razorpay',$2,49900,'INR','pending') RETURNING id`,
      [userId, orderId]
    );

    const rawBody = '{ "event":"payment.captured", "payload":{"payment":{"entity":{"id":"' +
      paymentId + '","order_id":"' + orderId +
      '","amount":49900,"currency":"INR","status":"captured","captured":true}}}}';

    const invalidSignature = await postWebhook(rawBody, '0'.repeat(64));
    assert.equal(invalidSignature.status, 400);
    let payment = await pool.query(
      'SELECT status,provider_payment_id FROM payments WHERE id=$1',
      [inserted.rows[0].id]
    );
    assert.equal(payment.rows[0].status, 'pending');
    assert.equal(payment.rows[0].provider_payment_id, null);

    const captured = await postWebhook(rawBody, sign(rawBody));
    assert.equal(captured.status, 200);
    const capturedBody = await captured.json();
    assert.equal(capturedBody.success, true);
    assert.equal(capturedBody.activated, true);

    const duplicate = await postWebhook(rawBody, sign(rawBody));
    assert.equal(duplicate.status, 200);
    const duplicateBody = await duplicate.json();
    assert.equal(duplicateBody.duplicate, true);

    payment = await pool.query(
      'SELECT status,provider_payment_id FROM payments WHERE id=$1',
      [inserted.rows[0].id]
    );
    assert.equal(payment.rows[0].status, 'verified');
    assert.equal(payment.rows[0].provider_payment_id, paymentId);

    const subscriptions = await pool.query(
      "SELECT COUNT(*)::int AS count FROM subscriptions WHERE user_id=$1 AND plan='pro' AND status='active'",
      [userId]
    );
    assert.equal(subscriptions.rows[0].count, 1);
    const linkedSubscription = await pool.query(
      "SELECT source_payment_id FROM subscriptions WHERE user_id=$1 AND plan='pro' AND status='active'",
      [userId]
    );
    assert.equal(Number(linkedSubscription.rows[0].source_payment_id), Number(inserted.rows[0].id));

    const refundBody = JSON.stringify({
      event: 'refund.processed',
      payload: { refund: { entity: {
        id: 'rfnd_webhookroute001',
        payment_id: paymentId,
        amount: 49900,
        status: 'processed'
      } } }
    });
    const refunded = await postWebhook(refundBody, sign(refundBody));
    assert.equal(refunded.status, 200);
    const refundResult = await refunded.json();
    assert.equal(refundResult.success, true);
    assert.equal(refundResult.fullyRefunded, true);

    const refundedPayment = await pool.query(
      'SELECT status FROM payments WHERE id=$1',
      [inserted.rows[0].id]
    );
    assert.equal(refundedPayment.rows[0].status, 'refunded');
    const cancelledSubscription = await pool.query(
      "SELECT status FROM subscriptions WHERE user_id=$1 AND source_payment_id=$2 AND plan='pro'",
      [userId, inserted.rows[0].id]
    );
    assert.equal(cancelledSubscription.rows[0].status, 'cancelled');

    const duplicateRefund = await postWebhook(refundBody, sign(refundBody));
    assert.equal(duplicateRefund.status, 200);
    assert.equal((await duplicateRefund.json()).duplicate, true);

    const malformed = '{not-json';
    const malformedResponse = await postWebhook(malformed, sign(malformed));
    assert.equal(malformedResponse.status, 400);

    const unsupportedBody = JSON.stringify({ event: 'payment.failed', payload: {} });
    const unsupported = await postWebhook(unsupportedBody, sign(unsupportedBody));
    assert.equal(unsupported.status, 200);
    assert.equal((await unsupported.json()).reason, 'unsupported_event');

    console.log('PASS: signed webhook route, invalid signature rejection, raw-body JSON validation, captured activation, duplicate idempotency and unsupported event handling.');
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise(resolve => child.once('exit', resolve));
    }
    await pool.end();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
