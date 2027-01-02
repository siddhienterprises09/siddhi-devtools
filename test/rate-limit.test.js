'use strict';

const assert = require('node:assert/strict');
const { consumeRateLimit } = require('../security/rate-limit');

async function run() {
  await assert.rejects(
    consumeRateLimit(null, 'api:127.0.0.1', 10, 60000),
    /requires PostgreSQL/
  );
  await assert.rejects(
    consumeRateLimit({ query: async () => ({ rows: [{ request_count: 1 }] }) }, '', 10, 60000),
    /Invalid rate-limit parameters/
  );
  await assert.rejects(
    consumeRateLimit({ query: async () => ({ rows: [{ request_count: 1 }] }) }, 'api:test', 0, 60000),
    /Invalid rate-limit parameters/
  );
  console.log('PASS: Shared rate limiter rejects unavailable storage and invalid parameters');

  const statements = [];
  let count = 0;
  const pool = {
    async query(sql, values) {
      statements.push({ sql, values });
      if (sql.includes('INSERT INTO rate_limit_counters')) {
        return { rows: [{ request_count: ++count }] };
      }
      return { rows: [] };
    }
  };

  assert.equal(await consumeRateLimit(pool, 'api:test', 2, 60000), true);
  assert.equal(await consumeRateLimit(pool, 'api:test', 2, 60000), true);
  assert.equal(await consumeRateLimit(pool, 'api:test', 2, 60000), false);
  assert.deepEqual(statements.slice(0, 3).map(item => item.values[0]), [
    'api:test', 'api:test', 'api:test'
  ]);
  console.log('PASS: Shared fixed-window counter permits the limit and rejects excess requests');

  const originalNow = Date.now;
  try {
    Date.now = () => 12345;
    const beforeBoundary = await consumeRateLimit({
      async query(sql, values) {
        assert.match(sql, /INSERT INTO rate_limit_counters/);
        return { rows: [{ request_count: 1 }] };
      }
    }, 'window:test', 5, 1000);
    assert.equal(beforeBoundary, true);
    Date.now = () => 13000;
    let windowId;
    await consumeRateLimit({
      async query(sql, values) {
        windowId = values[1];
        return { rows: [{ request_count: 1 }] };
      }
    }, 'window:test', 5, 1000);
    assert.equal(windowId, 13);
  } finally {
    Date.now = originalNow;
  }
  console.log('PASS: Fixed-window identifier advances at the configured boundary');

  const cleanupStatements = [];
  let cleanupInsertCount = 0;
  const cleanupPool = {
    async query(sql) {
      cleanupStatements.push(sql);
      if (sql.includes('INSERT INTO rate_limit_counters')) {
        return { rows: [{ request_count: ++cleanupInsertCount }] };
      }
      return { rows: [] };
    }
  };
  for (let i = 0; i < 100; i++) {
    await consumeRateLimit(cleanupPool, 'cleanup:test', 1000, 60000);
  }
  const cleanup = cleanupStatements.find(sql => sql.includes('DELETE FROM rate_limit_counters'));
  assert.ok(cleanup);
  assert.match(cleanup, /LIMIT 1000/);
  assert.match(cleanup, /INTERVAL '24 hours'/);
  console.log('PASS: Stale counter cleanup runs in bounded batches after 100 requests');

  const originalError = console.error;
  let cleanupFailureLogged = false;
  console.error = () => { cleanupFailureLogged = true; };
  try {
    for (let i = 0; i < 100; i++) {
      await consumeRateLimit({
        async query(sql) {
          if (sql.includes('INSERT INTO rate_limit_counters')) {
            return { rows: [{ request_count: 1 }] };
          }
          throw new Error('cleanup unavailable');
        }
      }, 'cleanup-failure:test', 10, 60000);
    }
  } finally {
    console.error = originalError;
  }
  assert.equal(cleanupFailureLogged, true);
  console.log('PASS: Cleanup failure is logged without failing the request decision');
}

run().catch(error => {
  console.error('RATE LIMIT TEST FAILED:', error);
  process.exitCode = 1;
});
