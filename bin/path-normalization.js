'use strict';

function normalizeProjectRelativePath(value) {
  if (typeof value !== 'string') throw new TypeError('Project-relative path must be a string.');
  return value.replace(/\\/g, '/');
}

module.exports = { normalizeProjectRelativePath };
