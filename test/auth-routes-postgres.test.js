'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const { assertIsolatedTestDatabase } = require('./postgres-test-database-guard');

const databaseUrl = process.env.AUTH_ROUTE_TEST_DATABASE_URL;
const expectedDatabase = 'devmate_auth_route_tests';
if (process.env.AUTH_ROUTE_TEST_ALLOW_SCHEMA !== '1' || !databaseUrl ||
    process.env.AUTH_ROUTE_TEST_EXPECTED_DATABASE !== expectedDatabase) {
  throw new Error('Refusing auth route tests without explicit isolated database guard.');
}

const pool = new Pool({ connectionString: databaseUrl });
const accessKey = 'c'.repeat(64);
let nextPort = 3240;

async function startServer(options = {}) {
  const port = nextPort++;
  let childStdout = '';
  let childStderr = '';
  const child = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      NODE_ENV: options.productionSmtpFailure ? 'production' : 'test',
      PGSSLMODE: 'disable',
      DATABASE_URL: databaseUrl,
      PORT: String(port),
      HOST: '127.0.0.1',
      DEVMATE_ACCESS_KEY: accessKey,
      ...(options.productionSmtpFailure ? {
        SMTP_HOST: 'smtp.example.invalid',
        SMTP_PORT: '587',
        SMTP_USER: 'mailer@example.invalid',
        SMTP_PASS: 'test-only-not-a-secret',
        SMTP_FROM: 'DevMate <mailer@example.invalid>',
        APP_BASE_URL: 'https://devmate.example.invalid',
        NODE_OPTIONS: '--require ' + path.join(__dirname, 'fixtures', 'fail-smtp-verification.js')
      } : {})
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { childStdout += chunk; });
  child.stderr.on('data', chunk => { childStderr += chunk; });
  child.on('error', error => { childStderr += '\nCHILD SPAWN ERROR: ' + error.message; });
  const startupFailure = () => 'DevMate server exited during auth route test startup (code=' + child.exitCode + ', signal=' + child.signalCode + ').\nstdout:\n' + childStdout + '\nstderr:\n' + childStderr;
  const baseUrl = 'http://127.0.0.1:' + port;
  try {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(startupFailure());
      try {
        const response = await fetch(baseUrl + '/api/health');
        if (response.ok) return { child, baseUrl };
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('DevMate server did not become ready for auth route tests.\nstdout:\n' + childStdout + '\\nstderr:\\n' + childStderr);
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await new Promise(resolve => {
    const timer = setTimeout(() => resolve(), 2000);
    child.once('close', () => { clearTimeout(timer); resolve(); });
  });
}

async function post(baseUrl, route, body) {
  return fetch(baseUrl + route, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      'X-DevMate-Key': accessKey
    },
    body: JSON.stringify(body)
  });
}

async function checkRoute({ route, body, allowedCount, expectedStatus, label, bodyForAttempt }) {
  await pool.query('TRUNCATE rate_limit_counters');
  const { child, baseUrl } = await startServer();
  try {
    for (let i = 0; i < allowedCount; i++) {
      const response = await post(baseUrl, route, bodyForAttempt ? bodyForAttempt(i) : body);
      assert.equal(response.status, expectedStatus, label + ' request ' + (i + 1));
    }
    const blocked = await post(baseUrl, route, body);
    assert.equal(blocked.status, 429, label + ' must be throttled at the configured limit + 1');
    console.log('PASS: HTTP ' + label + ' route enforces its shared PostgreSQL rate limit');
  } finally {
    await stopServer(child);
  }
}

async function run() {
  try {
    await assertIsolatedTestDatabase({ pool, connectionString: databaseUrl, expectedDatabase, allowSchema: process.env.AUTH_ROUTE_TEST_ALLOW_SCHEMA, label: 'authentication HTTP integration test' });
    await pool.query(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
    await checkRoute({
      route: '/api/auth/register',
      body: { email: 'route-register-0@example.invalid', password: 'correct-horse-battery-staple' },
      bodyForAttempt: i => ({ email: 'route-register-' + i + '@example.invalid', password: 'correct-horse-battery-staple' }),
      allowedCount: 5,
      expectedStatus: 201,
      label: 'registration'
    });
    await checkRoute({
      route: '/api/auth/login',
      body: { email: 'missing-login@example.invalid', password: 'not-the-password' },
      allowedCount: 10,
      expectedStatus: 401,
      label: 'login'
    });
    await checkRoute({
      route: '/api/auth/verify',
      body: { token: 'a'.repeat(64) },
      allowedCount: 20,
      expectedStatus: 400,
      label: 'email verification'
    });
    await checkRoute({
      route: '/api/auth/resend-verification',
      body: { email: 'missing-resend@example.invalid' },
      allowedCount: 3,
      expectedStatus: 200,
      label: 'resend verification'
    });

    // Exercise the real HTTP registration route in production mode while
    // forcing Nodemailer verification to fail before any account DB writes.
    await pool.query('TRUNCATE rate_limit_counters');
    const productionServer = await startServer({ productionSmtpFailure: true });
    try {
      const email = 'smtp-failure-http@example.invalid';
      const response = await post(productionServer.baseUrl, '/api/auth/register', {
        email,
        password: 'correct-horse-battery-staple'
      });
      assert.equal(response.status, 503);
      const payload = await response.json();
      assert.match(payload.error, /Email verification is temporarily unavailable/);
      const account = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
      assert.equal(account.rowCount, 0, 'SMTP verification failure must not create a database account');
      console.log('PASS: Production HTTP registration returns 503 and creates no account when SMTP verification fails');
    } finally {
      await stopServer(productionServer.child);
    }

    console.log('All DevMate authentication HTTP rate-limit integration tests passed.');
  } finally {
    await pool.end();
  }
}

run().catch(error => {
  console.error('AUTH ROUTE INTEGRATION TEST FAILED:', error);
  process.exitCode = 1;
});
