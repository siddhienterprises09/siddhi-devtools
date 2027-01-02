'use strict';

const fs = require('node:fs');
const path = require('node:path');

function canonicalDirectory(value, label) {
  if (typeof value !== 'string' || !value.trim() || !path.isAbsolute(value)) {
    throw new Error(label + ' must be an absolute directory path.');
  }

  const resolved = fs.realpathSync(value);
  if (!fs.statSync(resolved).isDirectory()) {
    throw new Error(label + ' must be a directory.');
  }
  return resolved;
}

function createProjectRootPolicy(configuredRoots) {
  const raw = Array.isArray(configuredRoots)
    ? configuredRoots
    : typeof configuredRoots === 'string'
      ? configuredRoots.split(path.delimiter)
      : [];

  const roots = raw.map(value => canonicalDirectory(value, 'Approved project root'));
  if (roots.length === 0) {
    throw new Error(
      'No project root is approved. Set DEVMATE_ALLOWED_PROJECT_ROOTS before starting the Local Agent.'
    );
  }

  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const approved = new Set(roots.map(normalize));

  function resolve(projectPath) {
    const candidate = canonicalDirectory(projectPath, 'Selected project path');
    if (!approved.has(normalize(candidate))) {
      throw new Error(
        'Project root is not approved for this Local Agent session. Restart the agent and approve this exact project folder.'
      );
    }
    return candidate;
  }

  return { resolve, roots: roots.slice() };
}

module.exports = { createProjectRootPolicy };
