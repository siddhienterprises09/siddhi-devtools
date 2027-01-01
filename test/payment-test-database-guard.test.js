'use strict';

const assert = require('node:assert/strict');
const {
  assertPaymentTestDatabase,
  isPrivateServerAddress,
  parseEffectiveConnection
} = require('./payment-test-database-guard');

const safeUrl = 'postgres://devmate:ci-password@localhost:5432/devmate_payment_tests';
const redirectedUrl = 'postgres://devmate:ci-password@localhost:5432/devmate_payment_tests?host=attacker.example';

assert.equal(parseEffectiveConnection(safeUrl).host, 'localhost');
assert.throws(
  () => parseEffectiveConnection(redirectedUrl),
  /effective PostgreSQL host must be a single loopback host/
);
assert.equal(isPrivateServerAddress('172.17.0.2'), true);
assert.equal(isPrivateServerAddress('172.18.0.2/32'), true);
assert.equal(isPrivateServerAddress('10.0.0.5'), true);
assert.equal(isPrivateServerAddress('127.0.0.1'), true);
assert.equal(isPrivateServerAddress('::1'), true);
assert.equal(isPrivateServerAddress('8.8.8.8'), false);
assert.equal(isPrivateServerAddress('2001:4860:4860::8888'), false);

(async () => {
  let queries = 0;
  const fakePool = { async query() { queries++; return { rows: [] }; } };
  await assert.rejects(
    assertPaymentTestDatabase({
      pool: fakePool,
      connectionString: redirectedUrl,
      expectedDatabase: 'devmate_payment_tests',
      allowDestructive: '1'
    }),
    /effective PostgreSQL host must be a single loopback host/
  );
  assert.equal(queries, 0, 'unsafe connection strings must be rejected before connecting');
  await assert.rejects(
    assertPaymentTestDatabase({
      pool: fakePool,
      connectionString: safeUrl,
      expectedDatabase: 'devmate_payment_tests',
      allowDestructive: undefined
    }),
    /explicit test-only opt-in/
  );
  assert.equal(queries, 0, 'missing opt-in must be rejected before connecting');
  console.log('PASS: payment test database guard rejects connection-string host overrides and requires explicit opt-in.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
