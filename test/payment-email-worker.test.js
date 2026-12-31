'use strict';

const assert = require('node:assert/strict');
const { processNextEmail, activationMessage, claimEmail, startEmailWorker } = require('../payments/email-worker');

function makePool({ attempts = 0, exhausted = false } = {}) {
  const calls = [];
  let selected = false;
  return {
    calls,
    async connect() {
      return {
        async query(sql, params) {
          const q = String(sql).replace(/\\s+/g, ' ').trim();
          calls.push({ q, params });
          if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [], rowCount: null };
          if (q.includes("SET status='failed',locked_until=NULL")) return { rows: [], rowCount: exhausted ? 1 : 0 };
          if (q.includes('FROM payment_email_outbox')) {
            if (selected || exhausted) return { rows: [], rowCount: 0 };
            selected = true;
            return { rows: [{ id: '3', payment_id: '8', user_id: '9', email: 'buyer@example.test', template: 'pro-activated', attempts }] };
          }
          if (q.includes('UPDATE payment_email_outbox') && q.includes('RETURNING attempts')) {
            return { rows: [{ attempts: attempts + 1 }], rowCount: 1 };
          }
          throw new Error('Unexpected client SQL: ' + q);
        },
        release() {}
      };
    },
    async query(sql, params) {
      const q = String(sql).replace(/\\s+/g, ' ').trim();
      calls.push({ q, params });
      return { rows: [], rowCount: 1 };
    }
  };
}

(async () => {
  const message = activationMessage({ email: '<buyer@example.test>' });
  assert.ok(!message.html.includes('<buyer@example.test>'));
  assert.ok(message.html.includes('&lt;buyer@example.test&gt;'));

  const originalFetch = global.fetch;
  try {
    let request;
    global.fetch = async (url, options) => {
      request = { url, options };
      return { ok: true, async json() { return { id: 'email_123' }; } };
    };
    const pool = makePool();
    const result = await processNextEmail(pool, { apiKey: 'test-key', from: 'DevMate <test@example.test>' });
    assert.equal(result.sent, true);
    assert.equal(request.url, 'https://api.resend.com/emails');
    assert.equal(request.options.headers.Authorization, 'Bearer test-key');
    assert.ok(pool.calls.some(x => x.q.includes("status='sent'")));

    global.fetch = async () => ({
      ok: false,
      async json() { return { message: 'provider unavailable' }; }
    });
    const exhaustedPool = makePool({ attempts: 5, exhausted: true });
    const exhausted = await claimEmail(exhaustedPool);
    assert.equal(exhausted, null);
    assert.ok(exhaustedPool.calls.some(x => x.q.includes("SET status='failed',locked_until=NULL")));

    const failedPool = makePool();
    const failed = await processNextEmail(failedPool, { apiKey: 'test-key', from: 'DevMate <test@example.test>' });
    assert.equal(failed.sent, false);
    assert.equal(failed.failedPermanently, false);
    assert.ok(failedPool.calls.some(x => x.q.includes("status=$2")));

    // Shutdown must wait for an in-flight provider request and outbox update.
    {
      let resolveFetch;
      let fetchStartedResolve;
      const fetchStarted = new Promise(resolve => { fetchStartedResolve = resolve; });
      global.fetch = () => {
        fetchStartedResolve();
        return new Promise(resolve => { resolveFetch = resolve; });
      };
      const workerPool = makePool();
      const stop = startEmailWorker(workerPool, {
        apiKey: 'test-key', from: 'DevMate <test@example.test>'
      }, { log() {}, error() {} });
      await fetchStarted;
      let stopped = false;
      const stopping = stop().then(() => { stopped = true; });
      await Promise.resolve();
      assert.equal(stopped, false, 'stop should wait while provider request is active');
      resolveFetch({ ok: true, async json() { return { id: 'email_shutdown_test' }; } });
      await stopping;
      assert.equal(stopped, true);
      assert.ok(workerPool.calls.some(x => x.q.includes("status='sent'")),
        'outbox should be updated before worker stop resolves');
    }

    console.log('Payment email worker success, retry and HTML escaping tests passed.');
  } finally {
    global.fetch = originalFetch;
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
