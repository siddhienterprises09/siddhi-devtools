'use strict';

const assert = require('node:assert/strict');
const { getClientIp } = require('../security/client-ip');

function request(remoteAddress, forwardedFor) {
  return {
    socket: { remoteAddress },
    headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}
  };
}

assert.equal(
  getClientIp(request('10.0.0.8', '198.51.100.7'), { RENDER: 'true' }),
  '10.0.0.8',
  'forwarded headers must not be trusted without an explicit proxy-hop setting'
);
assert.equal(
  getClientIp(request('10.0.0.8', '198.51.100.7'), { RENDER: 'false', TRUSTED_PROXY_HOPS: '1' }),
  '10.0.0.8',
  'local/non-Render requests must ignore forwarded headers'
);
assert.equal(
  getClientIp(request('10.0.0.8', '198.51.100.7'), { RENDER: 'true', TRUSTED_PROXY_HOPS: '1' }),
  '198.51.100.7'
);
assert.equal(
  getClientIp(request('10.0.0.8', '203.0.113.99, 198.51.100.7'), { RENDER: 'true', TRUSTED_PROXY_HOPS: '1' }),
  '198.51.100.7',
  'untrusted client-supplied prefix must not override the trusted proxy-appended client address'
);
assert.equal(
  getClientIp(request('10.0.0.8', '198.51.100.7, 203.0.113.10, 203.0.113.11'), { RENDER: 'true', TRUSTED_PROXY_HOPS: '2' }),
  '203.0.113.10'
);
assert.equal(
  getClientIp(request('10.0.0.8', '198.51.100.7, invalid'), { RENDER: 'true', TRUSTED_PROXY_HOPS: '1' }),
  '10.0.0.8',
  'malformed trusted suffix must fall back to the socket peer'
);
assert.notEqual(
  getClientIp(request('10.0.0.8', '198.51.100.7'), { RENDER: 'true', TRUSTED_PROXY_HOPS: '1' }),
  getClientIp(request('10.0.0.8', '198.51.100.8'), { RENDER: 'true', TRUSTED_PROXY_HOPS: '1' }),
  'distinct visitors must resolve to distinct rate-limit identities'
);

const server = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server.js'), 'utf8');
assert.match(server, /function rateLimit\(req, res\)\s*\{\s*const ip = getClientIp\(req\);/,
  'the general in-memory limiter must use the trusted client-IP helper');

console.log('PASS: client IP selection ignores spoofed prefixes and distinguishes visitors when proxy hops are explicitly trusted.');
