'use strict';

const assert = require('node:assert/strict');
const { provisionVerifiedAdmin } = require('../security/admin-bootstrap');

async function run() {
  const calls = [];
  const verifiedPool = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [{ role: 'admin' }] };
    }
  };
  const verified = await provisionVerifiedAdmin(verifiedPool, ' ADMIN@example.com ');
  assert.equal(verified.promoted, true);
  assert.equal(calls[0].values[0], 'admin@example.com');
  assert.match(calls[0].sql, /email_verified = TRUE/);
  assert.match(calls[0].sql, /ELSE 'user'/);
  console.log('PASS: Admin bootstrap promotes only verified email ownership');

  const unverifiedPool = {
    async query(sql) {
      assert.match(sql, /email_verified = TRUE/);
      return { rows: [{ role: 'user' }] };
    }
  };
  const unverified = await provisionVerifiedAdmin(unverifiedPool, 'admin@example.com');
  assert.equal(unverified.promoted, false);
  console.log('PASS: Unverified configured admin account remains a regular user');

  let databaseCalls = 0;
  const invalid = await provisionVerifiedAdmin({
    async query() { databaseCalls++; throw new Error('must not query'); }
  }, 'not-an-email');
  assert.equal(invalid.promoted, false);
  assert.equal(databaseCalls, 0);
  console.log('PASS: Invalid admin configuration is rejected before database access');
}

run().catch(error => {
  console.error('ADMIN BOOTSTRAP TEST FAILED:', error);
  process.exitCode = 1;
});
