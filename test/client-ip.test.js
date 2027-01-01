'use strict';

const assert = require('node:assert/strict');
const { getClientIp } = require('../security/client-ip');

const render = { RENDER: 'true', TRUSTED_PROXY_HOPS: '2' };
const local = { NODE_ENV: 'development' };
const request = (header, env = render, distinct) => ({
  socket: { remoteAddress: '10.0.0.8' },
  headers: header === undefined ? {} : { 'x-forwarded-for': header },
  ...(distinct ? { headersDistinct: { 'x-forwarded-for': distinct } } : {})
});

assert.equal(getClientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: {
  'x-forwarded-for': '198.51.100.7'
} }, local), '127.0.0.1');

// Two trusted proxy hops: select the address two positions from the right.
assert.equal(getClientIp(request('203.0.113.10, 198.51.100.20'), render), '203.0.113.10');

// A client-supplied prefix must not override the address appended by trusted proxies.
assert.equal(getClientIp(request('192.0.2.99, 203.0.113.10, 198.51.100.20'), render), '203.0.113.10');
assert.equal(getClientIp(request('spoofed, 203.0.113.10, 198.51.100.20'), render), '203.0.113.10');

// Malformed trusted suffixes and insufficient chains fail closed to the socket peer.
assert.equal(getClientIp(request('203.0.113.10, spoofed'), render), '10.0.0.8');
assert.equal(getClientIp(request('203.0.113.10'), render), '10.0.0.8');
assert.equal(getClientIp(request(undefined), render), '10.0.0.8');

// IPv6 is accepted and normalized.
assert.equal(getClientIp(request('2001:db8::1, 198.51.100.20'), render), '2001:db8::1');

// Multiple header lines are treated as one ordered list.
assert.equal(getClientIp(request(undefined, render, ['192.0.2.99', '203.0.113.10, 198.51.100.20']), render), '203.0.113.10');

// No explicit proxy-hop configuration means forwarded headers are ignored.
assert.equal(getClientIp(request('203.0.113.10, 198.51.100.20'), { RENDER: 'true' }), '10.0.0.8');

console.log('PASS: Client IP selection ignores spoofable left prefixes and validates the configured trusted suffix');
