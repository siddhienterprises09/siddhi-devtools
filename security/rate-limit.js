'use strict';

const MAX_BUCKET_KEY_LENGTH = 512;

async function consumeRateLimit(pool, key, limit, windowMs) {
  if (!pool || typeof pool.query !== 'function') {
    throw new Error('Shared rate limiting requires PostgreSQL.');
  }
  if (typeof key !== 'string' || key.length < 1 ||
      key.length > MAX_BUCKET_KEY_LENGTH ||
      !Number.isInteger(limit) || limit < 1 ||
      !Number.isInteger(windowMs) || windowMs < 1000) {
    throw new TypeError('Invalid shared rate-limit configuration.');
  }

  const windowId = Math.floor(Date.now() / windowMs);
  const result = await pool.query(
    `INSERT INTO rate_limit_counters
       (bucket_key, window_id, request_count, updated_at)
     VALUES ($1, $2, 1, NOW())
     ON CONFLICT (bucket_key) DO UPDATE SET
       window_id = EXCLUDED.window_id,
       request_count = CASE
         WHEN rate_limit_counters.window_id = EXCLUDED.window_id
           THEN rate_limit_counters.request_count + 1
         ELSE 1
       END,
       updated_at = NOW()
     RETURNING request_count`,
    [key, windowId]
  );

  const count = Number(result && result.rows && result.rows[0] &&
    result.rows[0].request_count);
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error('Shared rate-limit storage returned an invalid counter.');
  }

  return count <= limit;
}

async function cleanupRateLimitCounters(pool) {
  if (!pool || typeof pool.query !== 'function') {
    throw new Error('Rate-limit cleanup requires PostgreSQL.');
  }
  const result = await pool.query(
    "DELETE FROM rate_limit_counters WHERE updated_at < NOW() - INTERVAL '24 hours'"
  );
  return Number(result && result.rowCount || 0);
}

module.exports = { consumeRateLimit, cleanupRateLimitCounters };
