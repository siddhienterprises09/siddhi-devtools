'use strict';

const assert = require('node:assert/strict');
const { isLoopbackRequest } = require('../security/local-request');

function request(remoteAddress, headers = {}) {
  return { socket: { remoteAddress }, headers };
}

assert.equal(isLoopbackRequest(request('127.0.0.1')), true);
assert.equal(isLoopbackRequest(request('::1')), true);
assert.equal(isLoopbackRequest(request('::ffff:127.0.0.1')), true);
assert.equal(isLoopbackRequest(request('::FFFF:127.0.0.1')), true);

for (const address of [
  '192.0.2.10',
  '10.0.0.5',
  '::ffff:192.0.2.10',
  '2001:db8::1',
  '',
  undefined
]) {
  assert.equal(isLoopbackRequest(request(address)), false,
    'Non-loopback or missing peer address must be rejected: ' + address);
}

// Forwarding headers must not override the actual TCP peer address.
assert.equal(
  isLoopbackRequest(request('192.0.2.10', { 'x-forwarded-for': '127.0.0.1' })),
  false
);

console.log('PASS: Local workspace requests accept loopback peers and reject remote peers');
