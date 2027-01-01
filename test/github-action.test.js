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


const packageVersionPattern = /^(?:[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?|[A-Za-z][A-Za-z0-9._-]{0,49})$/;
assert.ok(action.includes(String.raw`[0-9]+\\.[0-9]+\\.[0-9]+`), 'action must validate three-part npm versions');
assert.match(action, /package-version must be a valid npm version or a named dist-tag/);
for (const accepted of ['latest', 'next', 'beta', 'v1', '1.2.3', '1.2.3-beta.1']) {
  assert.equal(packageVersionPattern.test(accepted), true, accepted + ' should be accepted');
}
for (const rejected of ['', '1', '1.2', '../latest', '-beta', 'bad tag', '1.2.3+build']) {
  assert.equal(packageVersionPattern.test(rejected), false, rejected + ' should be rejected');
}

console.log('GitHub Action metadata, safety, and package-version checks passed.');
