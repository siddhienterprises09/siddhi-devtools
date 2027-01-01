'use strict';

const assert = require('node:assert/strict');
const { assertIsolatedTestDatabase } = require('./postgres-test-database-guard');

async function rejects(connectionString, label) {
  let queries = 0;
  const pool = {
    async query() {
      queries++;
      return { rows: [{
        name: 'devmate_rate_limit_tests',
        address: '127.0.0.1',
        port: 5432,
        role: 'devmate'
      }] };
    }
  };
  await assert.rejects(
    () => assertIsolatedTestDatabase({
      pool,
      connectionString,
      expectedDatabase: 'devmate_rate_limit_tests',
      allowSchema: '1',
      label
    }),
    /effective connection/
  );
  assert.equal(queries, 0, 'unsafe connection strings must be rejected before connecting');
}

async function run() {
  await rejects(
    'postgres://devmate:password@localhost:5432/devmate_rate_limit_tests?host=example.com',
    'host override regression'
  );
  await rejects(
    'postgres://devmate:password@localhost:5432/devmate_rate_limit_tests?host=localhost,example.com',
    'multi-host override regression'
  );
  await rejects(
    'postgres://devmate:password@localhost:5432/devmate_rate_limit_tests?port=6543',
    'port override regression'
  );
  console.log('PASS: PostgreSQL test guard rejects connection-string host, multi-host and port overrides before DB access');
}

run().catch(error => {
  console.error('POSTGRES TEST DATABASE GUARD TEST FAILED:', error);
  process.exitCode = 1;
});
