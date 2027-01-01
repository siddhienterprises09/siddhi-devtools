'use strict';

const assert = require('node:assert/strict');
const { normalizeProjectRelativePath } = require('../bin/path-normalization');

assert.equal(normalizeProjectRelativePath('src\\app.js'), 'src/app.js');
assert.equal(normalizeProjectRelativePath('src\\nested\\app.js'), 'src/nested/app.js');
assert.equal(normalizeProjectRelativePath('src/app.js'), 'src/app.js');
assert.equal(normalizeProjectRelativePath('src\\\\app.js'), 'src//app.js');
assert.throws(() => normalizeProjectRelativePath(null), TypeError);

console.log('PASS: Local Agent normalizes Windows path separators');
