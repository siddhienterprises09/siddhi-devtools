'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertPaymentTestDatabase } = require('./payment-test-database-guard');

const databaseUrl = process.env.PAYMENT_VERIFY_TEST_DATABASE_URL;
const expectedDatabase = process.env.PAYMENT_VERIFY_TEST_EXPECTED_DATABASE;
if (!databaseUrl || !expectedDatabase) throw new Error('Dedicated payment verification test database settings are required.');
if (!/^[a-z0-9_]+$/i.test(expectedDatabase) || !/_tests?$/i.test(expectedDatabase)) {
  throw new Error('Refusing to run payment verification test against an unexpected database.');
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });
const port = 3239;
const baseUrl = `http://127.0.0.1:${port}`;
const keyId = 'rzp_test_route_ci';
const keySecret = 'route-test-only-secret';
const sessionToken = crypto.randomBytes(32).toString('hex');
const tokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');
const accessKey = 'c'.repeat(64);
let child;
let serverOutput = '';

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error('Test server exited before becoming ready. Output: ' + serverOutput);
    try {
      const response = await fetch(baseUrl + '/api/health');
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Payment verification test server did not become ready.');
}

async function run() {
  try {
    await assertPaymentTestDatabase({
      pool,
      connectionString: databaseUrl,
      expectedDatabase,
      allowDestructive: process.env.PAYMENT_VERIFY_TEST_ALLOW_SCHEMA,
      label: 'payment verification schema test'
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
        RAZORPAY_KEY_ID: keyId,
        RAZORPAY_KEY_SECRET: keySecret,
        PAYMENT_VERIFY_MOCK_ORDER_ID: 'order_successfulverify001',
        NODE_OPTIONS: '--require=' + path.join(__dirname, 'razorpay-fetch-mock.js')
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', chunk => { serverOutput += chunk.toString(); });
    child.stderr.on('data', chunk => { serverOutput += chunk.toString(); });
    await waitForServer();

    const user = await pool.query(
      "INSERT INTO users (email,password_hash) VALUES ($1,'test-hash') RETURNING id",
      [`payment-route-${Date.now()}@example.invalid`]
    );
    const userId = user.rows[0].id;
    await pool.query(
      "INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,NOW()+INTERVAL '1 hour')",
      [userId, tokenHash]
    );
    const orderId = 'order_staleprice001';
    const paymentId = 'pay_staleprice001';
    const signature = crypto.createHmac('sha256', keySecret)
      .update(orderId + '|' + paymentId).digest('hex');
    const inserted = await pool.query(
      `INSERT INTO payments (user_id,provider,provider_order_id,amount_paise,currency,status)
       VALUES ($1,'razorpay',$2,19900,'INR','pending') RETURNING id`,
      [userId, orderId]
    );

    const response = await fetch(baseUrl + '/api/payments/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': baseUrl,
        'x-devmate-key': accessKey,
        'Cookie': 'devmate_session=' + sessionToken
      },
      body: JSON.stringify({ orderId, paymentId, signature })
    });
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.code, 'PAYMENT_ORDER_PRICE_CHANGED');

    const payment = await pool.query(
      'SELECT status,provider_payment_id FROM payments WHERE id=$1',
      [inserted.rows[0].id]
    );
    assert.equal(payment.rows[0].status, 'pending');
    assert.equal(payment.rows[0].provider_payment_id, null);
    const subscriptions = await pool.query(
      "SELECT COUNT(*)::int AS count FROM subscriptions WHERE user_id=$1 AND plan='pro' AND status='active'",
      [userId]
    );
    assert.equal(subscriptions.rows[0].count, 0);

    // Previously verified payments at a superseded price must not be reactivated.
    const staleVerifiedOrderId = 'order_staleverified001';
    const staleVerifiedPaymentId = 'pay_staleverified001';
    const staleVerifiedSignature = crypto.createHmac('sha256', keySecret)
      .update(staleVerifiedOrderId + '|' + staleVerifiedPaymentId).digest('hex');
    const staleVerifiedInsert = await pool.query(
      `INSERT INTO payments (user_id,provider,provider_order_id,provider_payment_id,amount_paise,currency,status)
       VALUES ($1,'razorpay',$2,$3,19900,'INR','verified') RETURNING id`,
      [userId, staleVerifiedOrderId, staleVerifiedPaymentId]
    );
    const staleVerifiedResponse = await fetch(baseUrl + '/api/payments/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': baseUrl,
        'x-devmate-key': accessKey,
        'Cookie': 'devmate_session=' + sessionToken
      },
      body: JSON.stringify({
        orderId: staleVerifiedOrderId,
        paymentId: staleVerifiedPaymentId,
        signature: staleVerifiedSignature
      })
    });
    const staleVerifiedBody = await staleVerifiedResponse.json();
    assert.equal(staleVerifiedResponse.status, 409);
    assert.equal(staleVerifiedBody.code, 'PAYMENT_ORDER_PRICE_CHANGED');
    const preservedStaleVerified = await pool.query(
      'SELECT status,provider_payment_id FROM payments WHERE id=$1',
      [staleVerifiedInsert.rows[0].id]
    );
    assert.equal(preservedStaleVerified.rows[0].status, 'verified');
    assert.equal(preservedStaleVerified.rows[0].provider_payment_id, staleVerifiedPaymentId);
    const staleVerifiedSubscriptions = await pool.query(
      "SELECT COUNT(*)::int AS count FROM subscriptions WHERE user_id=$1 AND plan='pro' AND status='active'",
      [userId]
    );
    assert.equal(staleVerifiedSubscriptions.rows[0].count, 0);

    const validOrderId = 'order_successfulverify001';
    const validPaymentId = 'pay_successfulverify001';
    const validSignature = crypto.createHmac('sha256', keySecret)
      .update(validOrderId + '|' + validPaymentId).digest('hex');
    const validInserted = await pool.query(
      `INSERT INTO payments (user_id,provider,provider_order_id,amount_paise,currency,status)
       VALUES ($1,'razorpay',$2,49900,'INR','pending') RETURNING id`,
      [userId, validOrderId]
    );
    const verifyRequest = () => fetch(baseUrl + '/api/payments/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': baseUrl,
        'x-devmate-key': accessKey,
        'Cookie': 'devmate_session=' + sessionToken
      },
      body: JSON.stringify({ orderId: validOrderId, paymentId: validPaymentId, signature: validSignature })
    });
    const concurrentResponses = await Promise.all([verifyRequest(), verifyRequest()]);
    const concurrentBodies = await Promise.all(concurrentResponses.map(response => response.json()));
    assert.deepEqual(concurrentResponses.map(response => response.status).sort(), [200, 200]);
    assert.equal(concurrentBodies.filter(body => body.success && body.alreadyVerified).length, 1);
    assert.equal(concurrentBodies.filter(body => body.success && !body.alreadyVerified).length, 1);

    const verifiedPayment = await pool.query(
      'SELECT status,provider_payment_id FROM payments WHERE id=$1',
      [validInserted.rows[0].id]
    );
    assert.equal(verifiedPayment.rows[0].status, 'verified');
    assert.equal(verifiedPayment.rows[0].provider_payment_id, validPaymentId);
    const activeSubscriptions = await pool.query(
      "SELECT COUNT(*)::int AS count FROM subscriptions WHERE user_id=$1 AND plan='pro' AND status='active'",
      [userId]
    );
    assert.equal(activeSubscriptions.rows[0].count, 1);
    const activationEmails = await pool.query(
      "SELECT COUNT(*)::int AS count FROM payment_email_outbox WHERE payment_id=$1 AND template='pro-activated'",
      [validInserted.rows[0].id]
    );
    assert.equal(activationEmails.rows[0].count, 1,
      'browser-first payment verification must queue the activation email in the same transaction');
    console.log('PASS: stale pending and already-verified price rejection, successful captured-payment activation, activation email outbox and concurrent duplicate verification.');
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
