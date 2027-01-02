'use strict';

const assert = require('node:assert/strict');
const { getClientIp } = require('../security/client-ip');

const socket = '10.0.0.8';
const request = headers => ({
  socket: { remoteAddress: socket },
  headers: headers || {}
});

assert.equal(getClientIp(request()), socket);
assert.equal(getClientIp(request({ 'x-forwarded-for': '203.0.113.10' })), socket);
assert.equal(getClientIp(request({ 'x-forwarded-for': '192.0.2.99, 203.0.113.10, 198.51.100.20' })), socket);
assert.equal(getClientIp(request({ 'x-forwarded-for': 'spoofed, 203.0.113.10' })), socket);
assert.equal(getClientIp({ socket: {} }), 'unknown');
assert.equal(getClientIp(null), 'unknown');

console.log('PASS: client-controlled forwarded headers are ignored without verified proxy identities');
