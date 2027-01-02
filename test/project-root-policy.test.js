'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProjectRootPolicy } = require('../bin/project-root-policy');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'devmate-root-policy-'));
const approved = path.join(temp, 'approved');
const other = path.join(temp, 'other');
fs.mkdirSync(approved);
fs.mkdirSync(other);

try {
  const policy = createProjectRootPolicy([approved]);
  assert.equal(policy.resolve(approved), fs.realpathSync(approved));
  assert.throws(() => policy.resolve(other), /not approved/i);
  assert.throws(() => createProjectRootPolicy([]), /No project root is approved/i);
  assert.throws(() => policy.resolve(path.join(approved, 'missing')), /ENOENT/);
  console.log('Local Agent approved-root policy tests passed.');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
