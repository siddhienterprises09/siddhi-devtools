'use strict';

const assert = require('node:assert/strict');
const auth = require('../auth');
const nodemailer = require('nodemailer');

async function run() {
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

  // Production registration must fail closed when SMTP is missing or invalid.
  const productionEnvKeys = ['NODE_ENV', 'RENDER', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'APP_BASE_URL'];
  const previousProductionEnv = Object.fromEntries(
    productionEnvKeys.map(key => [key, process.env[key]])
  );
  let productionDbCalls = 0;
  const productionPool = {
    async connect() {
      productionDbCalls++;
      throw new Error('Production registration must stop before database access');
    }
  };
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.RENDER;
    for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'APP_BASE_URL']) {
      delete process.env[key];
    }

    const missingSmtp = await auth.register(
      productionPool, 'missing-smtp@example.com', 'correct-horse-battery-staple'
    );
    assert.equal(missingSmtp.status, 503);
    assert.match(missingSmtp.error, /Email verification is temporarily unavailable/);
    assert.equal(productionDbCalls, 0);
    console.log('PASS: Production registration fails closed when SMTP configuration is missing');

    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '25';
    process.env.SMTP_USER = 'mailer@example.com';
    process.env.SMTP_PASS = 'test-password-not-used';
    process.env.APP_BASE_URL = 'https://devmate.example.com';
    const invalidSmtp = await auth.register(
      productionPool, 'invalid-smtp@example.com', 'correct-horse-battery-staple'
    );
    assert.equal(invalidSmtp.status, 503);
    assert.equal(productionDbCalls, 0);
    console.log('PASS: Production registration fails closed when SMTP configuration is invalid');

    process.env.SMTP_PORT = '587';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_USER = 'mailer@example.com';
    process.env.SMTP_FROM = 'DevMate <mailer@example.com>';
    process.env.SMTP_PASS = 'test-password-not-used';
    process.env.APP_BASE_URL = 'https://devmate.example.com';

    const validConfig = auth.smtpConfig();
    assert.ok(validConfig, 'ordinary valid SMTP configuration should be accepted');
    for (const [key, value] of [
      ['SMTP_HOST', 'smtp.example.com\\r\\nX-Injected: yes'],
      ['SMTP_USER', 'mailer@example.com\\nX-Injected: yes'],
      ['SMTP_FROM', 'DevMate <mailer@example.com>\\rX-Injected: yes']
    ]) {
      const previous = process.env[key];
      process.env[key] = value;
      assert.equal(auth.smtpConfig(), null, key + ' must reject CR/LF characters');
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    console.log('PASS: SMTP config accepts ordinary values and rejects CR/LF in host, username and sender');

    const originalCreateTransport = nodemailer.createTransport;
    let verifyCalls = 0;
    nodemailer.createTransport = () => ({
      async verify() { verifyCalls++; throw new Error('simulated SMTP authentication failure'); },
      close() {}
    });
    try {
      const smtpFailure = await auth.register(
        productionPool, 'smtp-auth-failure@example.com', 'correct-horse-battery-staple'
      );
      assert.equal(verifyCalls, 1);
      assert.equal(smtpFailure.status, 503);
      assert.equal(productionDbCalls, 0);
      console.log('PASS: Production registration fails closed when SMTP connection/authentication verification fails');
    } finally {
      nodemailer.createTransport = originalCreateTransport;
    }
  } finally {
    for (const key of productionEnvKeys) {
      if (previousProductionEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousProductionEnv[key];
    }
  }

  let connectCalls = 0;
  const invalidPool = { async connect() { connectCalls++; throw new Error('must not connect'); } };
  const invalidEmail = await auth.register(invalidPool, 'not-an-email', 'a'.repeat(12));
  const weakPassword = await auth.register(invalidPool, 'valid@example.com', 'short');
  assert.equal(invalidEmail.status, 400);
  assert.equal(weakPassword.status, 400);
  assert.equal(connectCalls, 0);
  console.log('PASS: Registration rejects invalid email and weak password before DB access');

  const loginQueries = [];
  const pool = {
    async query(sql, values = []) {
      loginQueries.push({ sql, values });
      if (sql.includes('INSERT INTO rate_limit_counters')) {
        return { rows: [{ request_count: (this.rateCount = (this.rateCount || 0) + 1) }] };
      }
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
  const failingPool = {
    async query(sql) {
      if (sql.includes('INSERT INTO rate_limit_counters')) {
        return { rows: [{ request_count: (this.rateCount = (this.rateCount || 0) + 1) }] };
      }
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
  console.log('PASS: Login attempts are limited after ten failed attempts shared PostgreSQL window');


  // Email verification: valid tokens are hashed before lookup, consumed once,
  // and update the account inside a transaction.
  const crypto = require('node:crypto');
  const verificationToken = 'a'.repeat(64);
  const expectedTokenHash = crypto.createHash('sha256').update(verificationToken).digest('hex');
  const verificationQueries = [];
  const verificationClient = {
    async query(sql, values = []) {
      verificationQueries.push({ sql, values });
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
    item.sql.includes('expires_at > NOW()')
  ));
  assert.ok(expiredQueries.some(item => item.sql === 'ROLLBACK'));
  console.log('PASS: Expired or unknown verification tokens are rejected and rolled back');

  const unverifiedLoginPool = {
    async query(sql) {
      if (sql.includes('INSERT INTO rate_limit_counters')) {
        return { rows: [{ request_count: (this.rateCount = (this.rateCount || 0) + 1) }] };
      }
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

  const cooldownQueries = [];
  const cooldownClient = {
    async query(sql) {
      cooldownQueries.push(sql);
      if (sql.includes('SELECT id FROM email_verification_tokens')) {
        return { rows: [{ id: 'recent-token' }] };
      }
      return { rows: [] };
    },
    release() {}
  };
  const cooldownPool = {
    async query() {
      return { rows: [{
        id: '41', email: 'tester@example.com',
        email_verified: false, verification_required: true
      }] };
    },
    async connect() { return cooldownClient; }
  };
  const cooldownResult = await auth.resendVerification(cooldownPool, 'tester@example.com');
  assert.equal(cooldownResult.status, 200);
  assert.match(cooldownResult.message, /try again after a short wait/);
  assert.doesNotMatch(cooldownResult.message, /email has been sent/i);
  assert.ok(cooldownQueries.includes('ROLLBACK'));
  console.log('PASS: Resend cooldown does not claim a new email was sent');


  console.log('All DevMate authentication tests passed.');
}

run().catch(error => {
  console.error('AUTH TEST FAILED:', error);
  process.exitCode = 1;
});
