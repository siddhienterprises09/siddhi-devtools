'use strict';

const assert = require('node:assert/strict');
const { consumeRateLimit, cleanupRateLimitCounters } = require('../security/rate-limit');
const { getAuthRateLimitPolicy } = require('../security/auth-rate-limit');

async function run() {
  const calls = [];
  const pool = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [{ request_count: 1 }] };
    }
  };

  assert.equal(await consumeRateLimit(pool, 'register:127.0.0.1', 5, 60000), true);
  assert.match(calls[0].sql, /INSERT INTO rate_limit_counters/);
  assert.match(calls[0].sql, /ON CONFLICT \(bucket_key\) DO UPDATE/);
  assert.match(calls[0].sql, /request_count = CASE/);
  assert.equal(calls[0].values[0], 'register:127.0.0.1');
  console.log('PASS: Shared limiter uses an atomic PostgreSQL upsert');

  const verifyPolicy = getAuthRateLimitPolicy('/api/auth/verify');
  assert.deepEqual(verifyPolicy, { limit: 20, windowMs: 60000 });
  assert.equal(getAuthRateLimitPolicy('/api/auth/verify-email'), null);
  assert.deepEqual(getAuthRateLimitPolicy('/api/auth/register'), { limit: 5, windowMs: 900000 });
  assert.deepEqual(getAuthRateLimitPolicy('/api/auth/resend-verification'), { limit: 3, windowMs: 60000 });
  console.log('PASS: Authentication policies cover the actual verification endpoint');

  let serialized = Promise.resolve();
  let concurrentCount = 0;
  const concurrentPool = {
    async query() {
      let release;
      const prior = serialized;
      serialized = new Promise(resolve => { release = resolve; });
      await prior;
      concurrentCount++;
      const current = concurrentCount;
      release();
      return { rows: [{ request_count: current }] };
    }
  };
  const concurrentResults = await Promise.all(
    Array.from({ length: 20 }, () => consumeRateLimit(concurrentPool, 'concurrent:test', 5, 60000))
  );
  assert.equal(concurrentResults.filter(Boolean).length, 5);
  assert.equal(concurrentCount, 20);
  console.log('PASS: Concurrent limiter calls respect the shared threshold');

  let count = 0;
  const thresholdPool = {
    async query() {
      count++;
      return { rows: [{ request_count: count }] };
    }
  };
  assert.equal(await consumeRateLimit(thresholdPool, 'login:test', 2, 60000), true);
  assert.equal(await consumeRateLimit(thresholdPool, 'login:test', 2, 60000), true);
  assert.equal(await consumeRateLimit(thresholdPool, 'login:test', 2, 60000), false);
  console.log('PASS: Shared limiter allows the configured threshold and blocks the next request');

  const originalNow = Date.now;
  try {
    Date.now = () => 120000;
    let observedWindow;
    const rolloverPool = {
      async query(_sql, values) {
        observedWindow = values[1];
        return { rows: [{ request_count: 1 }] };
      }
    };
    await consumeRateLimit(rolloverPool, 'resend:test', 3, 60000);
    assert.equal(observedWindow, 2);
  } finally {
    Date.now = originalNow;
  }
  console.log('PASS: Shared limiter uses fixed time windows');

  await assert.rejects(
    () => consumeRateLimit(null, 'x', 1, 60000),
    /requires PostgreSQL/
  );
  await assert.rejects(
    () => consumeRateLimit(pool, '', 1, 60000),
    /Invalid shared rate-limit configuration/
  );
  await assert.rejects(
    () => consumeRateLimit(pool, 'x', 0, 60000),
    /Invalid shared rate-limit configuration/
  );
  await assert.rejects(
    () => consumeRateLimit(pool, 'x', 1, 999),
    /Invalid shared rate-limit configuration/
  );
  await assert.rejects(
    () => consumeRateLimit({ async query() { throw new Error('database unavailable'); } }, 'x', 1, 60000),
    /database unavailable/
  );
  await assert.rejects(
    () => consumeRateLimit({ async query() { return { rows: [] }; } }, 'x', 1, 60000),
    /invalid counter/
  );
  console.log('PASS: Shared limiter rejects invalid configuration and fails closed on database errors');

  let cleanupSql;
  const removed = await cleanupRateLimitCounters({
    async query(sql) {
      cleanupSql = sql;
      return { rowCount: 4 };
    }
  });
  assert.equal(removed, 4);
  assert.match(cleanupSql, /updated_at < NOW\(\) - INTERVAL '24 hours'/);
  await assert.rejects(
    () => cleanupRateLimitCounters(null),
    /requires PostgreSQL/
  );
  console.log('PASS: Stale rate-limit counters are eligible for 24-hour cleanup');

  console.log('All shared rate-limit tests passed.');
}

run().catch(error => {
  console.error('RATE-LIMIT TEST FAILED:', error);
  process.exitCode = 1;
});
