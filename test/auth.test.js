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
      if (/SELECT\\s+id,\\s*email,\\s*password_hash\\b/i.test(sql) && /FROM\\s+users\\b/i.test(sql)) {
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

  console.log('All DevMate authentication tests passed.');
}

run().catch(error => {
  console.error('AUTH TEST FAILED:', error);
  process.exitCode = 1;
});
