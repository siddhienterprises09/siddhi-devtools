'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configuredRoots, resolveApprovedProjectRoot } = require('../bin/agent-project-scope');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'devmate-approved-roots-'));
const approved = path.join(temp, 'approved');
const sibling = path.join(temp, 'sibling');
fs.mkdirSync(approved);
fs.mkdirSync(sibling);

try {
  const env = { DEVMATE_APPROVED_PROJECT_ROOTS: approved };
  assert.deepEqual(configuredRoots(env), [approved]);
  assert.equal(resolveApprovedProjectRoot(approved, env), fs.realpathSync(approved));
  assert.throws(() => resolveApprovedProjectRoot(sibling, env), /not on the locally approved/i);
  assert.throws(() => resolveApprovedProjectRoot(approved, {}), /No project folders are approved/i);
  assert.throws(() => resolveApprovedProjectRoot('relative/path', env), /absolute project path/i);
  assert.throws(() => resolveApprovedProjectRoot(sibling, { DEVMATE_APPROVED_PROJECT_ROOTS: '' }), /No project folders are approved/i);
  console.log('PASS: Local Agent only accepts exact locally approved project roots');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
