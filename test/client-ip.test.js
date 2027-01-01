'use strict';

const assert = require('node:assert/strict');
const { getClientIp } = require('../security/client-ip');

const render = { RENDER: 'true', TRUSTED_PROXY_HOPS: '2' };
const local = { NODE_ENV: 'development' };

assert.equal(getClientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: {
  'x-forwarded-for': '198.51.100.7'
} }, local), '127.0.0.1');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': '203.0.113.10, 198.51.100.20, 192.0.2.30'
} }, render), '203.0.113.10');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': 'spoofed, 198.51.100.20, 192.0.2.30'
} }, render), '10.0.0.8');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': '203.0.113.10, 198.51.100.20'
} }, render), '10.0.0.8');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': '203.0.113.10, 198.51.100.20, 192.0.2.30, 192.0.2.31'
} }, render), '10.0.0.8');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': '2001:db8::1, 198.51.100.20, 192.0.2.30'
} }, render), '2001:db8::1');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': '203.0.113.10, 198.51.100.20, 192.0.2.30'
} }, { RENDER: 'true' }), '10.0.0.8');

console.log('PASS: Client IP selection requires an explicit exact proxy-hop count and rejects malformed chains');
