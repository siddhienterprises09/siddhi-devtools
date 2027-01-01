'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const databaseUrl = process.env.PAYMENT_VERIFY_TEST_DATABASE_URL;
const expectedDatabase = process.env.PAYMENT_VERIFY_TEST_EXPECTED_DATABASE;
if (!databaseUrl || !expectedDatabase) throw new Error('Dedicated payment verification test database settings are required.');
if (process.env.PAYMENT_VERIFY_TEST_ALLOW_SCHEMA !== '1') {
  throw new Error('Refusing payment verification schema setup without PAYMENT_VERIFY_TEST_ALLOW_SCHEMA=1.');
}
const parsedUrl = new URL(databaseUrl);
const parsedDatabase = decodeURIComponent(parsedUrl.pathname.slice(1));
const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
if (
  parsedDatabase !== expectedDatabase ||
  !/_tests?$/i.test(expectedDatabase) ||
  !allowedHosts.has(parsedUrl.hostname) ||
  parsedUrl.searchParams.has('host') ||
  parsedUrl.searchParams.has('hostaddr') ||
  parsedUrl.username !== 'devmate' ||
  parsedUrl.port !== '5432'
) {
  throw new Error('Refusing payment verification schema setup: only the approved disposable local devmate:5432 database is permitted.');
}

const pool = new Pool({ connectionString: databaseUrl, max: 3 });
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
    const server = await pool.query(
      'SELECT current_database() AS name, inet_server_addr()::text AS address, inet_server_port() AS port, current_user AS role'
    );
    const connected = server.rows[0];
    const address = connected?.address;
        const isLocalTestServerAddress = address => {
      if (address === '::1') return true;
      const octets = (address || '').split('.').map(Number);
      if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
        return false;
      }
      const [first, second] = octets;
      return first === 127 ||
        first === 10 ||
        (first === 192 && second === 168) ||
        (first === 172 && second >= 16 && second <= 31);
    };
    if (
      !isLocalTestServerAddress(address) ||
      connected?.name !== expectedDatabase ||
      Number(connected?.port) !== 5432 ||
      connected?.role !== 'devmate'
    ) {
      throw new Error('Refusing payment verification schema setup: connected PostgreSQL server must be loopback, disposable, port 5432, and role devmate.');
    }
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
    console.log('PASS: stale-price rejection, successful captured-payment activation and concurrent duplicate verification.');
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
