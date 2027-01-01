'use strict';

const assert = require('node:assert/strict');
const { buildDatabasePoolConfig } = require('../database/pool-config');

const base = {
  DATABASE_URL: 'postgres://devmate:secret@db.example.test:5432/devmate?sslmode=require',
  NODE_ENV: 'production',
  RENDER: 'true'
};

const secure = buildDatabasePoolConfig(base);
assert.equal(secure.ssl.rejectUnauthorized, true);
assert.equal(new URL(secure.connectionString).searchParams.has('sslmode'), false);
assert.equal(secure.max, 5);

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

console.log('PASS: PostgreSQL TLS verification is enabled by default and cannot be disabled in production.');
