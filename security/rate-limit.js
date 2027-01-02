'use strict';

let cleanupTick = 0;

async function consumeRateLimit(pool, key, limit, windowMs) {
  if (!pool || typeof pool.query !== 'function') {
    throw new Error('Shared rate limiting requires PostgreSQL.');
  }
  if (typeof key !== 'string' || !key || !Number.isSafeInteger(limit) || limit < 1 ||
      !Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new TypeError('Invalid rate-limit parameters.');
  }

  const windowId = Math.floor(Date.now() / windowMs);
  const result = await pool.query(
    `INSERT INTO rate_limit_counters (bucket_key, window_id, request_count, updated_at)
     VALUES ($1, $2, 1, NOW())
     ON CONFLICT (bucket_key) DO UPDATE SET
       window_id = GREATEST(rate_limit_counters.window_id, EXCLUDED.window_id),
       request_count = CASE
         WHEN EXCLUDED.window_id > rate_limit_counters.window_id THEN 1
         WHEN EXCLUDED.window_id = rate_limit_counters.window_id
           THEN rate_limit_counters.request_count + 1
         ELSE rate_limit_counters.request_count
       END,
       updated_at = NOW()
     RETURNING request_count`,
    [key, windowId]
  );
  if (!result || !Array.isArray(result.rows) || !result.rows[0] ||
      !Number.isSafeInteger(Number(result.rows[0].request_count))) {
    throw new Error('Shared rate-limit storage returned an invalid result.');
  }
  cleanupTick++;
  if (cleanupTick >= 100) {
    cleanupTick = 0;
    // Delete stale buckets in bounded batches; never scan/delete the full table at once.
    await pool.query(
      `WITH stale AS (
         SELECT bucket_key FROM rate_limit_counters
         WHERE updated_at < NOW() - INTERVAL '24 hours'
         ORDER BY updated_at ASC
         LIMIT 1000
       )
       DELETE FROM rate_limit_counters AS counters
       USING stale
       WHERE counters.bucket_key = stale.bucket_key`
    ).catch(error => {
      console.error('Rate-limit counter cleanup failed:', error.message);
    });
  }
  return Number(result.rows[0].request_count) <= limit;
}

module.exports = { consumeRateLimit };
