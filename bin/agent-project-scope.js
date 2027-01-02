'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Resolve a project root only when it is explicitly listed in
 * DEVMATE_APPROVED_PROJECT_ROOTS (path.delimiter-separated absolute paths).
 * The allowlist is supplied by the local machine owner, not by web requests.
 */
function configuredRoots(env = process.env) {
  const raw = env.DEVMATE_APPROVED_PROJECT_ROOTS;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw.split(path.delimiter).map(value => value.trim()).filter(Boolean);
}

function resolveApprovedProjectRoot(candidate, env = process.env) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) {
    throw new Error('Enter an absolute project path.');
  }

  const allowed = configuredRoots(env);
  if (allowed.length === 0) {
    throw new Error(
      'No project folders are approved. Set DEVMATE_APPROVED_PROJECT_ROOTS on this computer to the exact folder paths you approve, then restart the Local Agent.'
    );
  }

  const requested = fs.realpathSync(candidate);
  const stat = fs.statSync(requested);
  if (!stat.isDirectory()) throw new Error('Project path is not a directory.');

  const approved = allowed.some(root => {
    if (!path.isAbsolute(root)) return false;
    try {
      return fs.realpathSync(root) === requested;
    } catch {
      return false;
    }
  });

  if (!approved) {
    throw new Error('Project folder is not on the locally approved folder list.');
  }

  return requested;
}

module.exports = { configuredRoots, resolveApprovedProjectRoot };
