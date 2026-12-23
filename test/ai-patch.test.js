const assert = require('node:assert/strict');
const { applyAiPatches } = require('../bin/ai-patch');

const original = 'const value = 1;\n';
const valid = JSON.stringify({ patches: [{ find: 'const value = 1;', replace: 'const value = 2;' }] });
assert.equal(applyAiPatches(original, valid, 'app.js'), 'const value = 2;\n');
assert.throws(() => applyAiPatches(original, JSON.stringify({ patches: [{ find: 'missing', replace: 'x' }] }), 'app.js'), /exactly once/);
assert.throws(() => applyAiPatches('x x', JSON.stringify({ patches: [{ find: 'x', replace: 'y' }] }), 'app.js'), /exactly once/);
assert.throws(() => applyAiPatches(original, JSON.stringify({ patches: [{ find: 'const value = 1;', replace: 'const value = ;' }] }), 'app.js'), /Unexpected|Invalid|missing/);
assert.throws(() => applyAiPatches('{"name":"old"}', JSON.stringify({ patches: [{ find: '"name":"old"', replace: '"name":' }] }), 'data.json'));
console.log('AI patch helper tests passed.');
