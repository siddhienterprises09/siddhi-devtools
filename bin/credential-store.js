'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

function runChecked(run, command, args, label) {
  const result = run(command, args, { encoding: 'utf8', windowsHide: true });
  if (result && result.error) throw new Error(label + ': ' + result.error.message);
  if (!result || result.status !== 0) {
    throw new Error(label + ': ' + ((result && (result.stderr || result.stdout)) || 'command failed'));
  }
}

function windowsIdentity(options, run) {
  if (options.identity) return options.identity;
  const result = run('whoami.exe', [], { encoding: 'utf8', windowsHide: true });
  if (!result || result.status !== 0 || !String(result.stdout || '').trim()) {
    throw new Error('The current Windows identity could not be determined.');
  }
  return String(result.stdout).trim().split(/\r?\n/)[0].trim();
}

function secureWindowsDirectory(directory, identity, run) {
  // Disable inherited access and explicitly retain the current user, SYSTEM,
  // and local Administrators. Remove common broad access groups.
  runChecked(run, 'icacls', [
    directory,
    '/inheritance:r',
    '/grant:r',
    identity + ':(OI)(CI)F',
    '*S-1-5-18:(OI)(CI)F',
    '*S-1-5-32-544:(OI)(CI)F'
  ], 'Could not secure credential directory ACL');

  runChecked(run, 'icacls', [
    directory,
    '/remove:g',
    '*S-1-1-0',
    '*S-1-5-11',
    '*S-1-5-32-545'
  ], 'Could not remove broad credential-directory access');

  runChecked(run, 'icacls', [directory, '/verify'], 'Credential-directory ACL verification failed');
}

function secureWindowsFile(filePath, identity, run) {
  runChecked(run, 'icacls', [
    filePath,
    '/inheritance:r',
    '/grant:r',
    identity + ':(F)',
    '*S-1-5-18:(F)',
    '*S-1-5-32-544:(F)'
  ], 'Could not secure temporary credential file ACL');
  runChecked(run, 'icacls', [filePath, '/verify'], 'Temporary credential ACL verification failed');
}

function saveCliToken(token, filePath, options = {}) {
  if (typeof token !== 'string' || !/^sdv_[a-f0-9]{64}$/i.test(token)) {
    throw new Error('Invalid token format. A DevMate CLI token should begin with sdv_.');
  }
  if (typeof filePath !== 'string' || !filePath) {
    throw new Error('A credential file path is required.');
  }

  const fsImpl = options.fs || fs;
  const platform = options.platform || process.platform;
  const run = options.spawnSync || spawnSync;
  const randomBytes = options.randomBytes || crypto.randomBytes;
  const directory = path.dirname(path.resolve(filePath));
  const destination = path.resolve(filePath);
  const tempPath = destination + '.tmp-' + randomBytes(16).toString('hex');
  let fd = null;
  let tempOwned = false;

  try {
    fsImpl.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const directoryStat = fsImpl.lstatSync(directory);
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      throw new Error('Credential directory must be a real directory, not a symbolic link.');
    }

    let identity = null;
    if (platform === 'win32') {
      identity = windowsIdentity(options, run);
      secureWindowsDirectory(directory, identity, run);
    } else {
      fsImpl.chmodSync(directory, 0o700);
    }

    // Exclusive open establishes ownership. Never clean up a path unless this
    // invocation successfully created it.
    fd = fsImpl.openSync(tempPath, 'wx', 0o600);
    tempOwned = true;

    if (platform === 'win32') {
      // The file is still empty while its ACL is hardened and verified.
      secureWindowsFile(tempPath, identity, run);
    } else {
      fsImpl.fchmodSync(fd, 0o600);
    }

    fsImpl.writeFileSync(fd, JSON.stringify({ token }) + '\n', { encoding: 'utf8' });
    fsImpl.fsyncSync(fd);
    fsImpl.closeSync(fd);
    fd = null;

    fsImpl.renameSync(tempPath, destination);
    tempOwned = false;
    return destination;
  } catch (error) {
    if (fd !== null) {
      try { fsImpl.closeSync(fd); } catch {}
    }
    if (tempOwned) {
      try {
        fsImpl.unlinkSync(tempPath);
      } catch (cleanupError) {
        throw new Error(
          'Credential permissions could not be secured and owned temporary-file cleanup failed. ' +
          'Check and manually delete ' + tempPath + ' if it exists. Original error: ' +
          error.message + '. Cleanup error: ' + cleanupError.message
        );
      }
    }
    throw new Error(
      'Could not securely save CLI credentials; the previous credential file was left untouched. ' +
      error.message
    );
  }
}

module.exports = { saveCliToken };
