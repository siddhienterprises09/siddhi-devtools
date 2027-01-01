'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const metadata = fs.readFileSync(path.join(root, 'action.yml'), 'utf8');
const action = fs.readFileSync(path.join(root, 'action/index.js'), 'utf8');

assert.match(metadata, /using: node24/);
assert.match(metadata, /error-text:/);
assert.match(metadata, /log-file:/);
assert.match(metadata, /package-version:/);
assert.doesNotMatch(metadata, /value:\s*\$\{\{\s*steps\./);
assert.match(action, /Provide exactly one of error-text or log-file/);
assert.match(action, /log-file must point to a file inside GITHUB_WORKSPACE/);
assert.match(action, /spawnSync\(process\.execPath/);
assert.match(action, /timeout: 120000/);
assert.doesNotMatch(action, /shell:\s*true/);

console.log('GitHub Action metadata and safety checks passed.');
