'use strict';

const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { consumeRateLimit } = require('../security/rate-limit');
const { assertIsolatedTestDatabase } = require('./postgres-test-database-guard');

async function run() {
  const databaseUrl = process.env.RATE_LIMIT_TEST_DATABASE_URL;
  const expectedDatabase = process.env.RATE_LIMIT_TEST_EXPECTED_DATABASE;
  if (process.env.RATE_LIMIT_TEST_ALLOW_SCHEMA !== '1' ||
      !databaseUrl || expectedDatabase !== 'devmate_rate_limit_tests') {
    throw new Error('Refusing PostgreSQL rate-limit test without the explicit isolated database guard.');
  }
  const pool = new Pool({ connectionString: databaseUrl, max: 20 });
  try {
    await assertIsolatedTestDatabase({
      pool,
      connectionString: databaseUrl,
      expectedDatabase,
      allowSchema: process.env.RATE_LIMIT_TEST_ALLOW_SCHEMA,
      label: 'PostgreSQL rate-limit test'
    });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS rate_limit_counters (
        bucket_key TEXT PRIMARY KEY,
        window_id BIGINT NOT NULL,
        request_count INTEGER NOT NULL CHECK (request_count > 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query('TRUNCATE rate_limit_counters');
    const results = await Promise.all(
      Array.from({ length: 40 }, () =>
        consumeRateLimit(pool, 'concurrent:integration-test', 10, 60000)
      )
    );
    assert.equal(results.filter(Boolean).length, 10);
    const stored = await pool.query(
      'SELECT request_count FROM rate_limit_counters WHERE bucket_key = $1',
      ['concurrent:integration-test']
    );
    assert.equal(Number(stored.rows[0].request_count), 40);
    console.log('PASS: Real PostgreSQL concurrent upserts enforce the exact threshold');

    await pool.query('DROP TABLE rate_limit_counters');
    await assert.rejects(
      () => consumeRateLimit(pool, 'database-failure:test', 1, 60000),
      error => error && error.code === '42P01'
    );
    console.log('PASS: Real PostgreSQL storage failure rejects instead of allowing requests');
  } finally {
    await pool.end();
  }
}

run().catch(error => {
  console.error('POSTGRES RATE-LIMIT TEST FAILED:', error);
  process.exitCode = 1;
});
