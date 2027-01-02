'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const required = [
  'bin/siddhi.js',
  'bin/agent.js',
  'bin/local-agent-limits.js',
  'bin/path-normalization.js',
  'bin/smart-fix.js',
  'bin/ai-patch.js',
  'bin/project-diagnose.js',
  'server.js',
  'auth.js',
  'database/schema.sql',
  'database/pool-config.js',
  'security/admin-bootstrap.js',
  'security/local-request.js',
  'security/subscription-access.js',
  'payments/runtime-config.js',
  'payments/order-service.js'
];
for (const file of required) {
  assert.ok(pkg.files.some(entry => entry === file || (entry.endsWith('/') && file.startsWith(entry))),
    'npm files allowlist is missing required runtime file: ' + file);
  assert.ok(fs.existsSync(path.join(__dirname, '..', file)), 'required runtime file is missing: ' + file);
}
assert.equal(pkg.bin.siddhi, 'bin/siddhi.js');
console.log('PASS: npm package allowlist contains required CLI and server runtime files.');
