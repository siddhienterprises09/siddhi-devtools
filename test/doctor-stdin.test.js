'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const cli = path.join(__dirname, '..', 'bin', 'siddhi.js');
const errorText = 'Error: Cannot find module express';

const result = spawnSync(process.execPath, [cli, 'doctor'], {
  input: errorText,
  encoding: 'utf8',
  timeout: 5000
});

assert.equal(result.error, undefined, result.error && result.error.message);
assert.equal(result.status, 0, result.stderr || 'Doctor CLI should exit successfully.');
assert.match(result.stdout, /Module not found/);
assert.match(result.stdout, /Node\.js cannot resolve an imported module/);
assert.match(result.stdout, /does not automatically repair files/i);

console.log('Doctor stdin integration test passed.');
