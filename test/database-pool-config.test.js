'use strict';

const assert = require('node:assert/strict');
const { buildDatabasePoolConfig } = require('../database/pool-config');

const base = {
  DATABASE_URL: 'postgres://devmate:secret@db.example.test:5432/devmate?sslmode=require',
  NODE_ENV: 'production',
  RENDER: 'true'
};

const renderInternal = buildDatabasePoolConfig(base);
assert.equal(renderInternal.ssl.rejectUnauthorized, false);
assert.equal(new URL(renderInternal.connectionString).searchParams.has('sslmode'), false);
assert.equal(renderInternal.max, 5);

const strictTls = buildDatabasePoolConfig({
  DATABASE_URL: 'postgres://devmate:secret@db.example.test:5432/devmate',
  NODE_ENV: 'production',
  PGSSLMODE: 'verify-full'
});
assert.equal(strictTls.ssl.rejectUnauthorized, true);

const renderDefault = buildDatabasePoolConfig({
  DATABASE_URL: 'postgres://devmate:secret@db.example.test:5432/devmate',
  NODE_ENV: 'production',
  RENDER: 'true'
});
assert.equal(renderDefault.ssl.rejectUnauthorized, false);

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

console.log('PASS: Render uses encrypted TLS for managed PostgreSQL internal connections; strict certificate verification remains available and production plaintext is blocked.');
