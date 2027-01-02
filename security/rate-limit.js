'use strict';

async function consumeRateLimit(pool, key, limit, windowMs) {
  if (!pool || typeof pool.query !== 'function') {
    throw new Error('Shared rate limiting requires PostgreSQL.');
  }
  const windowId = Math.floor(Date.now() / windowMs);
  const result = await pool.query(
    `INSERT INTO rate_limit_counters (bucket_key, window_id, request_count, updated_at)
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
  return Number(result.rows[0].request_count) <= limit;
}

module.exports = { consumeRateLimit };
