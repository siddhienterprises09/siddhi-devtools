'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(
  path.join(__dirname, '../bin/siddhi.js'),
  'utf8'
);

assert.match(source, /npm dependency conflict \(ERESOLVE\)/);
assert.match(source, /Module not found/);
assert.match(source, /File or directory not found/);
assert.match(source, /Permission error/);
assert.match(source, /Package version not found/);
assert.match(source, /JavaScript syntax error/);
assert.match(source, /Unclassified Node\.js\/npm error/);

assert.match(source, /Project Health Doctor/);

assert.match(source, /No files were changed|No project files changed|Read-only checks/i);

console.log('Doctor rule and safety smoke tests passed.');