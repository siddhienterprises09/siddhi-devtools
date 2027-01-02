'use strict';

const assert = require('node:assert/strict');
const { buildDatabasePoolConfig } = require('../database/pool-config');

const productionBase = {
  DATABASE_URL: 'postgres://devmate:secret@db.example.test:5432/devmate',
  NODE_ENV: 'production'
};

const strictDefault = buildDatabasePoolConfig(productionBase);
assert.equal(strictDefault.ssl.rejectUnauthorized, true);
assert.equal(new URL(strictDefault.connectionString).searchParams.has('sslmode'), false);
assert.equal(strictDefault.max, 5);

const renderDefault = buildDatabasePoolConfig({
  ...productionBase,
  RENDER: 'true'
});
assert.equal(renderDefault.ssl.rejectUnauthorized, true);

const strictTls = buildDatabasePoolConfig({
  ...productionBase,
  PGSSLMODE: 'verify-full'
});
assert.equal(strictTls.ssl.rejectUnauthorized, true);

assert.throws(
  () => buildDatabasePoolConfig({
    ...productionBase,
    PGSSLMODE: 'require'
  }),
  /require PGSSLMODE=verify-full/
);
assert.throws(
  () => buildDatabasePoolConfig({
    ...productionBase,
    RENDER: 'true',
    DATABASE_URL: 'postgres://devmate:secret@db.example.test:5432/devmate?sslmode=require'
  }),
  /require PGSSLMODE=verify-full/
);
assert.throws(
  () => buildDatabasePoolConfig({ ...productionBase, PGSSLMODE: 'disable' }),
  /not permitted in production/
);
assert.throws(
  () => buildDatabasePoolConfig({ ...productionBase, PGSSLMODE: 'prefer' }),
  /Unsupported or insecure PGSSLMODE/
);
assert.equal(buildDatabasePoolConfig({}), null);

const localPlaintext = buildDatabasePoolConfig({
  DATABASE_URL: 'postgres://localhost/devmate',
  PGSSLMODE: 'disable',
  NODE_ENV: 'development'
});
assert.equal(localPlaintext.ssl, false);

const localRequire = buildDatabasePoolConfig({
  DATABASE_URL: 'postgres://localhost/devmate',
  PGSSLMODE: 'require',
  NODE_ENV: 'development'
});
assert.equal(localRequire.ssl.rejectUnauthorized, false);

console.log('PASS: production defaults to PostgreSQL certificate and hostname validation; weaker TLS modes are rejected; development compatibility is preserved.');
