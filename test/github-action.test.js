'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const isAllowedPackageVersion = require('../action/package-version');
const { writeOutput, readWorkspaceLogFile } = require('../action');

const root = path.join(__dirname, '..');
const metadata = fs.readFileSync(path.join(root, 'action.yml'), 'utf8');
const action = fs.readFileSync(path.join(root, 'action/index.js'), 'utf8');

assert.match(metadata, /using: node24/);
assert.match(metadata, /error-text:/);
assert.match(metadata, /log-file:/);
assert.match(metadata, /package-version:/);
assert.doesNotMatch(metadata, /value:\s*\$\{\{\s*steps\./);
assert.match(action, /Provide exactly one of error-text or log-file/);
assert.match(action, /log-file must point to a file inside GITHUB_WORKSPACE/);\nassert.match(action, /O_NOFOLLOW/);\nassert.match(action, /1 MiB safety limit/);
assert.match(action, /spawnSync\(process\.execPath/);
assert.match(action, /timeout: 120000/);
assert.doesNotMatch(action, /shell:\s*true/);
assert.match(action, /crypto\.randomBytes\(16\)/);
assert.match(action, /while \(text\.includes\(delimiter\)\)/);
assert.match(action, /isAllowedPackageVersion\(version\)/);


const tempDirectory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'devmate-action-test-'));
try {
  const outputFile = path.join(tempDirectory, 'github-output');
  writeOutput('diagnosis', 'First line\nSecond line', outputFile);
  const written = fs.readFileSync(outputFile, 'utf8');
  const match = written.match(/^diagnosis<<([A-Za-z0-9_]+)\nFirst line\nSecond line\n\1\n$/);
  assert.ok(match, 'writeOutput should write a valid GitHub multiline output record');
  assert.ok(match[1].startsWith('DEVMATE_'), 'output delimiter should use the DevMate prefix');
} finally {
  fs.rmSync(tempDirectory, { recursive: true, force: true });
}

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'devmate-workspace-test-'));
const workspace = path.join(workspaceRoot, 'workspace');
const outside = path.join(workspaceRoot, 'outside.log');
try {
  fs.mkdirSync(workspace);
  const validLog = path.join(workspace, 'build.log');
  fs.writeFileSync(validLog, 'safe test log');
  fs.writeFileSync(outside, 'outside workspace');

  assert.equal(
    readWorkspaceLogFile(workspace, 'build.log'),
    'safe test log',
    'a regular workspace log should be read as text'
  );
  assert.throws(
    () => readWorkspaceLogFile(workspace, '../outside.log'),
    /inside GITHUB_WORKSPACE/,
    'parent-directory traversal should be rejected'
  );
  assert.throws(
    () => readWorkspaceLogFile(workspace, 'missing.log'),
    /ENOENT|no such file/i,
    'a missing log should be rejected'
  );
  assert.throws(
    () => readWorkspaceLogFile(workspace, '.'),
    /regular file|EISDIR/i,
    'a directory should not be accepted as a log'
  );

  const oversizedLog = path.join(workspace, 'oversized.log');
  fs.writeFileSync(oversizedLog, 'x'.repeat(1024 * 1024 + 1));
  assert.throws(
    () => readWorkspaceLogFile(workspace, 'oversized.log'),
    /1 MiB safety limit/,
    'logs over the fixed size limit should be rejected'
  );

  const symlinkPath = path.join(workspace, 'outside-link.log');
  try {
    fs.symlinkSync(outside, symlinkPath, 'file');
    assert.throws(
      () => readWorkspaceLogFile(workspace, 'outside-link.log'),
      /ELOOP|symbolic link|too many levels/i,
      'a symlink to an outside file should be rejected'
    );
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES' && error.code !== 'ENOSYS') throw error;
    console.log('Symlink test skipped: this runner does not permit creating file symlinks.');
  }
} finally {
  fs.rmSync(workspaceRoot, { recursive: true, force: true });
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

// Exercise the Action entry point's input validation without invoking npm or the network.
function runAction(environment) {
  return spawnSync(process.execPath, [path.join(root, 'action/index.js')], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_WORKSPACE: root, ...environment }
  });
}

const neitherInput = runAction({ INPUT_ERROR_TEXT: '', INPUT_LOG_FILE: '' });
assert.equal(neitherInput.status, 1, 'the Action should reject a request with neither input');
assert.match(neitherInput.stderr, /Provide exactly one of error-text or log-file/);

const bothInputs = runAction({
  INPUT_ERROR_TEXT: 'Cannot find module express',
  INPUT_LOG_FILE: 'README.md'
});
assert.equal(bothInputs.status, 1, 'the Action should reject a request with both inputs');
assert.match(bothInputs.stderr, /Provide exactly one of error-text or log-file/);

const invalidVersion = runAction({
  INPUT_ERROR_TEXT: 'Cannot find module express',
  INPUT_PACKAGE_VERSION: '../latest'
});
assert.equal(invalidVersion.status, 1, 'the Action should reject an unsafe package version');
assert.match(invalidVersion.stderr, /package-version must be a valid npm version/);

console.log('GitHub Action metadata, safety, and package-version checks passed.');
