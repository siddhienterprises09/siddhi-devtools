'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isAllowedPackageVersion = require('../action/package-version');
const { writeOutput } = require('../action');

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
assert.match(action, /crypto\.randomBytes\(16\)/);
assert.match(action, /while \(text\.includes\(delimiter\)\)/);
assert.match(action, /isAllowedPackageVersion\(version\)/);


const tempDirectory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'devmate-action-test-'));
try {
  const outputFile = path.join(tempDirectory, 'github-output');
  writeOutput('diagnosis', 'First line\\nSecond line', outputFile);
  const written = fs.readFileSync(outputFile, 'utf8');
  const match = written.match(/^diagnosis<<([A-Za-z0-9_]+)\\nFirst line\\nSecond line\\n\\1\\n$/);
  assert.ok(match, 'writeOutput should write a valid GitHub multiline output record');
  assert.ok(match[1].startsWith('DEVMATE_'), 'output delimiter should use the DevMate prefix');
} finally {
  fs.rmSync(tempDirectory, { recursive: true, force: true });
}

for (const accepted of [
  'latest',
  'next',
  'beta',
  'release_candidate',
  'release-candidate',
  '1.2.3',
  '1.2.3-beta.1',
  '1.2.3+build.7'
]) {
  assert.equal(isAllowedPackageVersion(accepted), true, accepted + ' should be accepted');
}

for (const rejected of [
  '',
  '1',
  '1.2',
  '01.2.3',
  '1.2.3-01',
  '../latest',
  '-beta',
  'bad tag',
  'latest/../main'
]) {
  assert.equal(isAllowedPackageVersion(rejected), false, rejected + ' should be rejected');
}

console.log('GitHub Action metadata, safety, and package-version checks passed.');
