'use strict';

const assert = require('node:assert/strict');
const { buildDatabasePoolConfig } = require('../database/pool-config');

const base = {
  DATABASE_URL: 'postgres://devmate:secret@db.example.test:5432/devmate',
  NODE_ENV: 'production',
  RENDER: 'true'
};

const renderInternal = buildDatabasePoolConfig({ ...base, PGSSLMODE: 'require' });
assert.equal(renderInternal.ssl.rejectUnauthorized, false);
assert.equal(new URL(renderInternal.connectionString).searchParams.has('sslmode'), false);
assert.equal(renderInternal.max, 5);

const strictTls = buildDatabasePoolConfig({ ...base, PGSSLMODE: 'verify-full' });
assert.equal(strictTls.ssl.rejectUnauthorized, true);

assert.throws(
  () => buildDatabasePoolConfig({ ...base, PGSSLMODE: 'disable' }),
  /not permitted in production/
);
assert.throws(
  () => buildDatabasePoolConfig({ ...base, PGSSLMODE: 'prefer' }),
  /Unsupported or insecure PGSSLMODE/
);
assert.equal(buildDatabasePoolConfig({}), null);

const localPlaintext = buildDatabasePoolConfig({
  DATABASE_URL: 'postgres://localhost/devmate',
  PGSSLMODE: 'disable',
  NODE_ENV: 'development'
});
assert.equal(localPlaintext.ssl, false);

console.log('PASS: require keeps TLS encrypted without certificate validation; strict modes validate certificates.');
