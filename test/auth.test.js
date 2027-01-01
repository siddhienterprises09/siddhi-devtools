'use strict';

const assert = require('node:assert/strict');
const auth = require('../auth');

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
    async query() {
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
  console.log('PASS: Login attempts are limited after ten failed attempts per process window');

  // Required email verification blocks login until the account is verified.
  const unverifiedPool = {
    async query(sql, values = []) {
      if (sql.includes('SELECT id, email, password_hash')) {
        return { rows: [{
          id: '52', email: 'unverified@example.com',
          password_hash: storedPasswordHash,
          email_verified: false, verification_required: true
        }] };
      }
      if (sql.includes('INSERT INTO sessions')) throw new Error('Unverified user must not receive a session');
      throw new Error('Unexpected SQL in unverified login test: ' + sql);
    }
  };
  const unverified = await auth.login(
    unverifiedPool,
    { socket: { remoteAddress: 'auth-test-unverified' }, headers: {} },
    { setHeader() { throw new Error('Unverified login must not set a cookie'); } },
    'unverified@example.com',
    'correct-horse-battery-staple'
  );
  assert.equal(unverified.status, 403);
  assert.equal(unverified.verificationRequired, true);
  console.log('PASS: Required email verification blocks session creation');

  // Verification tokens are hashed before lookup, then consumed transactionally.
  const verificationToken = 'a'.repeat(64);
  const expectedTokenHash = require('node:crypto')
    .createHash('sha256').update(verificationToken).digest('hex');
  const verificationStatements = [];
  const verificationClient = {
    async query(sql, values = []) {
      verificationStatements.push({ sql, values });
      if (sql.startsWith('SELECT id, user_id FROM email_verification_tokens')) {
        assert.equal(values[0], expectedTokenHash);
        return { rows: [{ id: 'token-1', user_id: '52' }] };
      }
      return { rows: [] };
    },
    release() {}
  };
  const verificationPool = { async connect() { return verificationClient; } };
  const verified = await auth.verifyEmail(verificationPool, verificationToken);
  assert.equal(verified.status, 200);
  assert.ok(verificationStatements.some(x => x.sql.includes('UPDATE users SET email_verified = TRUE')));
  assert.ok(verificationStatements.some(x => x.sql.includes('DELETE FROM email_verification_tokens')));
  assert.equal(verificationStatements.at(-1).sql, 'COMMIT');
  const invalidVerification = await auth.verifyEmail(verificationPool, 'invalid');
  assert.equal(invalidVerification.status, 400);
  console.log('PASS: Email verification hashes and consumes valid tokens; rejects malformed tokens');

  const resendUnknown = await auth.resendVerification({
    async query(sql, values) {
      assert.ok(sql.includes('FROM users WHERE email = $1'));
      assert.equal(values[0], 'missing@example.com');
      return { rows: [] };
    }
  }, ' MISSING@example.com ');
  assert.equal(resendUnknown.status, 200);
  assert.match(resendUnknown.message, /If verification is required/);
  console.log('PASS: Resend endpoint uses a generic response for unknown accounts');

  console.log('All DevMate authentication tests passed.');
}

run().catch(error => {
  console.error('AUTH TEST FAILED:', error);
  process.exitCode = 1;
});
