'use strict';

const assert = require('node:assert/strict');
const auth = require('../auth');

async function run() {
  // SMTP config must enforce TLS and production email verification without network I/O.
  const smtpKeys = ['NODE_ENV', 'RENDER', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'APP_BASE_URL', 'SMTP_SECURE', 'SMTP_FROM'];
  const smtpSaved = Object.fromEntries(smtpKeys.map(key => [key, process.env[key]]));
  try {
    process.env.NODE_ENV = 'production';
    process.env.RENDER = 'true';
    process.env.SMTP_HOST = 'smtp.example.test';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'test-user';
    process.env.SMTP_PASS = 'test-password-placeholder';
    process.env.APP_BASE_URL = 'https://devmate.example.test';
    process.env.SMTP_FROM = 'test@example.test';
    process.env.SMTP_SECURE = 'true';
    const startTls = auth.smtpConfig();
    assert.ok(startTls);
    assert.equal(startTls.secure, false);
    const startTlsTransport = auth.createMailer(startTls);
    assert.equal(startTlsTransport.options.requireTLS, true);
    assert.equal(startTlsTransport.options.secure, false);
    assert.equal(startTlsTransport.options.tls.minVersion, 'TLSv1.2');

    process.env.SMTP_PORT = '465';
    const implicitTls = auth.smtpConfig();
    assert.ok(implicitTls);
    assert.equal(implicitTls.secure, true);
    const implicitTlsTransport = auth.createMailer(implicitTls);
    assert.equal(implicitTlsTransport.options.secure, true);
    assert.equal(implicitTlsTransport.options.requireTLS, false);
    assert.equal(implicitTlsTransport.options.tls.minVersion, 'TLSv1.2');

    for (const invalid of ['25', '2525', '5870']) {
      process.env.SMTP_PORT = invalid;
      assert.equal(auth.smtpConfig(), null);
    }
    process.env.SMTP_PORT = '587';
    process.env.APP_BASE_URL = 'http://localhost:3000';
    assert.equal(auth.smtpConfig(), null);
    process.env.APP_BASE_URL = 'https://user:pass@devmate.example.test';
    assert.equal(auth.smtpConfig(), null);
    process.env.APP_BASE_URL = 'https://devmate.example.test/?token=unsafe';
    assert.equal(auth.smtpConfig(), null);
    process.env.APP_BASE_URL = 'https://devmate.example.test';
    process.env.SMTP_HOST = 'smtp.example.test\r\nBcc:attacker@example.test';
    assert.equal(auth.smtpConfig(), null);
    console.log('PASS: Production SMTP requires safe HTTPS and TLS submission settings');
  } finally {
    for (const [key, value] of Object.entries(smtpSaved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  let storedPasswordHash;
  const statements = [];

  const client = {
    async query(sql, values = []) {
      statements.push({ sql, values });
      if (sql.includes('INSERT INTO users')) {
        storedPasswordHash = values[1];
        return { rows: [{ id: '41', email: values[0], created_at: new Date() }] };
      }
      return { rows: [] };
    },
    release() {}
  };

  const registrationPool = {
    async connect() { return client; }
  };

  const registered = await auth.register(
    registrationPool,
    '  TESTER@example.com ',
    'correct-horse-battery-staple'
  );
  assert.equal(registered.status, 201);
  assert.equal(registered.user.email, 'tester@example.com');
  assert.match(storedPasswordHash, /^[a-f0-9]{32}:[a-f0-9]{128}$/i);
  assert.ok(statements.some(item =>
    item.sql.includes('INSERT INTO users')
  ));
  assert.ok(statements.some(item =>
    item.sql.includes('INSERT INTO subscriptions')
  ));
  console.log('PASS: Registration normalizes email and stores a password hash');

  let connectCalls = 0;
  const invalidPool = { async connect() { connectCalls++; throw new Error('must not connect'); } };
  const invalidEmail = await auth.register(invalidPool, 'not-an-email', 'a'.repeat(12));
  const weakPassword = await auth.register(invalidPool, 'valid@example.com', 'short');
  assert.equal(invalidEmail.status, 400);
  assert.equal(weakPassword.status, 400);
  assert.equal(connectCalls, 0);
  console.log('PASS: Registration rejects invalid email and weak password before DB access');

  // Production must not create accounts when verification email cannot be sent.
  const productionKeys = ['NODE_ENV', 'RENDER', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'APP_BASE_URL'];
  const productionSaved = Object.fromEntries(productionKeys.map(key => [key, process.env[key]]));
  try {
    for (const key of productionKeys) delete process.env[key];
    process.env.NODE_ENV = 'production';
    let productionDbCalls = 0;
    const productionRegistration = await auth.register({
      async connect() { productionDbCalls++; throw new Error('must not connect'); }
    }, 'production@example.com', 'correct-horse-battery-staple');
    assert.equal(productionRegistration.status, 503);
    assert.equal(productionDbCalls, 0);
  } finally {
    for (const [key, value] of Object.entries(productionSaved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  console.log('PASS: Production registration fails closed without SMTP configuration');


  const loginQueries = [];
  const pool = {
    async query(sql, values = []) {
      loginQueries.push({ sql, values });
      if (sql.includes('INSERT INTO rate_limit_counters')) return { rows: [{ request_count: 1 }] };
      if (sql.includes('SELECT id, email, password_hash') && sql.includes('FROM users')) {
        return { rows: [{ id: '41', email: 'tester@example.com', password_hash: storedPasswordHash }] };
      }
      if (sql.includes('INSERT INTO sessions')) return { rows: [] };
      if (sql.includes('SELECT u.id, u.email, u.role')) {
        return { rows: [{ id: '41', email: 'tester@example.com', role: 'user' }] };
      }
      if (sql.includes('DELETE FROM sessions')) return { rows: [] };
      throw new Error('Unexpected SQL in auth test: ' + sql);
    }
  };

  let cookie;
  const req = { socket: { remoteAddress: 'auth-test-login-success' }, headers: {} };
  const res = { setHeader(name, value) { if (name === 'Set-Cookie') cookie = value; } };
  const loggedIn = await auth.login(pool, req, res, 'TESTER@example.com', 'correct-horse-battery-staple');
  assert.equal(loggedIn.status, 200);
  assert.equal(loggedIn.user.email, 'tester@example.com');
  assert.match(cookie, /^devmate_session=[a-f0-9]{64}; HttpOnly; Secure; SameSite=Lax;/);
  assert.ok(loginQueries.some(item => item.sql.includes('INSERT INTO sessions')));
  console.log('PASS: Login verifies password and issues a secure HTTP-only session cookie');

  const current = await auth.currentUser(pool, {
    headers: { cookie: cookie.split(';')[0] }
  });
  assert.equal(current.email, 'tester@example.com');
  const sessionLookup = loginQueries.find(item => item.sql.includes('SELECT u.id, u.email, u.role'));
  assert.match(sessionLookup.sql, /expires_at > NOW\(\)/);
  console.log('PASS: Current-user lookup requires a non-expired database session');

  let clearedCookie;
  const logout = await auth.logout(pool, {
    headers: { cookie: cookie.split(';')[0] }
  }, {
    setHeader(name, value) { if (name === 'Set-Cookie') clearedCookie = value; }
  });
  assert.equal(logout.status, 200);
  assert.match(clearedCookie, /Max-Age=0/);
  assert.ok(loginQueries.some(item => item.sql.includes('DELETE FROM sessions')));
  console.log('PASS: Logout deletes the session and clears the cookie');

  let failedLookups = 0;
  let rateCount = 0;
  const failingPool = {
    async query(sql) {
      if (sql.includes('INSERT INTO rate_limit_counters')) return { rows: [{ request_count: ++rateCount }] };
      failedLookups++;
      return { rows: [] };
    }
  };
  const rateReq = { socket: { remoteAddress: 'auth-test-rate-limit' }, headers: {} };
  const rateRes = { setHeader() {} };
  for (let i = 0; i < 10; i++) {
    const result = await auth.login(failingPool, rateReq, rateRes, 'missing@example.com', 'wrong-password');
    assert.equal(result.status, 401);
  }
  const limited = await auth.login(failingPool, rateReq, rateRes, 'missing@example.com', 'wrong-password');
  assert.equal(limited.status, 429);
  assert.equal(failedLookups, 10);
  assert.equal(rateCount, 11);
  console.log('PASS: Login attempts are limited after ten attempts in the shared database window');

  const unavailable = await auth.login({ async query() { throw new Error('database unavailable'); } },
    rateReq, rateRes, 'missing@example.com', 'wrong-password');
  assert.equal(unavailable.status, 503);
  assert.match(unavailable.error, /temporarily unavailable/i);
  console.log('PASS: Login fails closed when shared rate-limit storage is unavailable');


  // Email verification: valid tokens are hashed before lookup, consumed once,
  // and update the account inside a transaction.
  const crypto = require('node:crypto');
  const verificationToken = 'a'.repeat(64);
  const expectedTokenHash = crypto.createHash('sha256').update(verificationToken).digest('hex');
  const verificationQueries = [];
  const verificationClient = {
    async query(sql, values = []) {
      verificationQueries.push({ sql, values });
      if (sql.includes('SELECT user_id FROM email_verification_tokens')) {
        return { rows: [{ user_id: '41' }] };
      }
      if (sql.includes('SELECT id, user_id FROM email_verification_tokens')) {
        return { rows: [{ id: '9', user_id: '41' }] };
      }
      return { rows: [] };
    },
    release() {}
  };
  const verificationPool = { async connect() { return verificationClient; } };
  const verified = await auth.verifyEmail(verificationPool, verificationToken);
  assert.equal(verified.status, 200);
  const tokenLookup = verificationQueries.find(item =>
    item.sql.includes('SELECT id, user_id FROM email_verification_tokens')
  );
  assert.equal(tokenLookup.values[0], expectedTokenHash);
  assert.ok(verificationQueries.some(item =>
    item.sql.includes('UPDATE users SET email_verified = TRUE')
  ));
  assert.ok(verificationQueries.some(item =>
    item.sql.includes('DELETE FROM email_verification_tokens WHERE user_id = $1')
  ));
  assert.ok(verificationQueries.some(item => item.sql === 'COMMIT'));
  console.log('PASS: Email verification hashes the token, verifies the account and consumes the token');

  let invalidTokenDbCalls = 0;
  const noDbPool = { async connect() { invalidTokenDbCalls++; throw new Error('must not connect'); } };
  const malformedToken = await auth.verifyEmail(noDbPool, 'not-a-token');
  assert.equal(malformedToken.status, 400);
  assert.equal(invalidTokenDbCalls, 0);
  console.log('PASS: Malformed verification tokens are rejected before database access');

  const expiredQueries = [];
  const expiredClient = {
    async query(sql, values = []) {
      expiredQueries.push({ sql, values });
      return { rows: [] };
    },
    release() {}
  };
  const expired = await auth.verifyEmail(
    { async connect() { return expiredClient; } },
    'b'.repeat(64)
  );
  assert.equal(expired.status, 400);
  assert.ok(expiredQueries.some(item =>
    item.sql.includes('expires_at > clock_timestamp()')
  ));
  assert.ok(expiredQueries.some(item => item.sql === 'ROLLBACK'));
  console.log('PASS: Expired or unknown verification tokens are rejected and rolled back');

  const unverifiedLoginPool = {
    async query(sql) {
      if (sql.includes('INSERT INTO rate_limit_counters')) return { rows: [{ request_count: 1 }] };
      if (sql.includes('SELECT id, email, password_hash')) {
        return { rows: [{
          id: '41',
          email: 'tester@example.com',
          password_hash: storedPasswordHash,
          email_verified: false,
          verification_required: true
        }] };
      }
      throw new Error('Unverified login must not create a session');
    }
  };
  const unverifiedLogin = await auth.login(
    unverifiedLoginPool,
    { socket: { remoteAddress: 'auth-test-unverified-login' }, headers: {} },
    { setHeader() { throw new Error('Unverified login must not set a cookie'); } },
    'tester@example.com',
    'correct-horse-battery-staple'
  );
  assert.equal(unverifiedLogin.status, 403);
  assert.equal(unverifiedLogin.verificationRequired, true);
  console.log('PASS: Login is blocked until required email verification is complete');

  const unknownResend = await auth.resendVerification({
    async query() { return { rows: [] }; }
  }, 'unknown@example.com');
  assert.equal(unknownResend.status, 200);
  assert.match(unknownResend.message, /If verification is required/);
  console.log('PASS: Resend response does not disclose whether an account exists');

  const recentResendQueries = [];
  const recentResendClient = {
    async query(sql, values = []) {
      recentResendQueries.push({ sql, values });
      if (sql.includes('SELECT id FROM email_verification_tokens')) return { rows: [{ id: '77' }] };
      return { rows: [] };
    },
    release() {}
  };
  const recentResend = await auth.resendVerification({
    async query() {
      return { rows: [{ id: '41', email: 'tester@example.com', email_verified: false, verification_required: true }] };
    },
    async connect() { return recentResendClient; }
  }, 'tester@example.com');
  assert.equal(recentResend.status, 200);
  assert.ok(recentResendQueries.some(item => item.sql.includes("created_at > clock_timestamp() - INTERVAL '60 seconds'")));
  assert.ok(recentResendQueries.some(item => item.sql === 'ROLLBACK'));
  assert.ok(!recentResendQueries.some(item => item.sql.includes('INSERT INTO email_verification_tokens')));
  console.log('PASS: Verification resend enforces a transactional 60-second per-account cooldown');

  const availableResendQueries = [];
  const availableResendClient = {
    async query(sql, values = []) { availableResendQueries.push({ sql, values }); return { rows: [] }; },
    release() {}
  };
  const availableResend = await auth.resendVerification({
    async query() {
      return { rows: [{ id: '41', email: 'tester@example.com', email_verified: false, verification_required: true }] };
    },
    async connect() { return availableResendClient; }
  }, 'tester@example.com');
  assert.equal(availableResend.status, 200);
  assert.ok(availableResendQueries.some(item => item.sql.includes('pg_advisory_xact_lock(hashtextextended')));
  assert.ok(availableResendQueries.some(item => item.sql.includes('INSERT INTO email_verification_tokens')));
  assert.ok(availableResendQueries.some(item => item.sql === 'COMMIT'));
  console.log('PASS: Verification resend issues a fresh token after the cooldown expires');



  console.log('All DevMate authentication tests passed.');
}

run().catch(error => {
  console.error('AUTH TEST FAILED:', error);
  process.exitCode = 1;
});
