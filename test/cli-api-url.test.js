'use strict';

const assert = require('node:assert/strict');
const { resolveApiBase } = require('../bin/api-url');

const production = { NODE_ENV: 'production' };
assert.equal(resolveApiBase(production), 'https://devmate-siddhi.onrender.com');
assert.equal(
  resolveApiBase({ NODE_ENV: 'test', DEVMATE_API_URL: 'https://staging.example.test', DEVMATE_TRUSTED_API_HOSTS: 'staging.example.test' }),
  'https://staging.example.test'
);
assert.equal(
  resolveApiBase({ NODE_ENV: 'development', DEVMATE_API_URL: 'http://localhost:4312', DEVMATE_ALLOW_INSECURE_LOCAL_API: '1' }),
  'http://localhost:4312'
);
assert.equal(
  resolveApiBase({ NODE_ENV: 'development', DEVMATE_API_URL: 'http://[::1]:4312', DEVMATE_ALLOW_INSECURE_LOCAL_API: '1' }),
  'http://[::1]:4312'
);

for (const [label, env] of [
  ['public HTTP', { NODE_ENV: 'development', DEVMATE_API_URL: 'http://example.com' }],
  ['HTTP without explicit opt-in', { NODE_ENV: 'development', DEVMATE_API_URL: 'http://localhost:3000' }],
  ['HTTP in production', { NODE_ENV: 'production', DEVMATE_API_URL: 'http://localhost:3000', DEVMATE_ALLOW_INSECURE_LOCAL_API: '1' }],
  ['untrusted HTTPS host', { NODE_ENV: 'development', DEVMATE_API_URL: 'https://evil.example' }],
  ['staging host in production', { NODE_ENV: 'production', DEVMATE_API_URL: 'https://staging.example.test', DEVMATE_TRUSTED_API_HOSTS: 'staging.example.test' }],
  ['embedded credentials', { NODE_ENV: 'development', DEVMATE_API_URL: 'https://user:pass@devmate-siddhi.onrender.com' }],
  ['query string', { NODE_ENV: 'development', DEVMATE_API_URL: 'https://devmate-siddhi.onrender.com?next=evil' }],
  ['fragment', { NODE_ENV: 'development', DEVMATE_API_URL: 'https://devmate-siddhi.onrender.com#fragment' }],
  ['unsupported protocol', { NODE_ENV: 'development', DEVMATE_API_URL: 'ftp://devmate-siddhi.onrender.com' }]
]) {
  assert.throws(() => resolveApiBase(env), Error, label);
}
console.log('CLI API URL security tests passed.');
