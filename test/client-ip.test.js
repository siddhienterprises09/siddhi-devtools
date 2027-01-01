'use strict';

const assert = require('node:assert/strict');
const { getClientIp } = require('../security/client-ip');

const render = { RENDER: 'true' };
const local = { NODE_ENV: 'development' };

assert.equal(getClientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: {
  'x-forwarded-for': '198.51.100.7'
} }, local), '127.0.0.1');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': '203.0.113.10, 198.51.100.20'
} }, render), '198.51.100.20');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': 'spoofed, not-an-ip, 2001:db8::1'
} }, render), '2001:db8::1');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headersDistinct: {
  'x-forwarded-for': ['192.0.2.1', '203.0.113.2']
}, headers: {} }, render), '203.0.113.2');

assert.equal(getClientIp({ socket: { remoteAddress: '10.0.0.8' }, headers: {
  'x-forwarded-for': 'spoofed, invalid'
} }, render), '10.0.0.8');

console.log('PASS: Client IP selection validates addresses and prefers the rightmost proxy-appended value');
