'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

function saveCliToken(token, filePath, options = {}) {
  if (typeof token !== 'string' || !/^sdv_[a-f0-9]{64}$/i.test(token)) throw new Error('Invalid token format. A DevMate CLI token should begin with sdv_.');
  if (typeof filePath !== 'string' || !filePath) throw new Error('A credential file path is required.');
  const fsImpl = options.fs || fs;
  const platform = options.platform || process.platform;
  const run = options.spawnSync || spawnSync;
  const tempPath = filePath + '.tmp-' + crypto.randomBytes(8).toString('hex');
  let tempCreated = false;

  try {
    fsImpl.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    tempCreated = true;
    fsImpl.writeFileSync(tempPath, JSON.stringify({ token }) + '\n', { mode: 0o600, flag: 'wx' });
    if (platform !== 'win32') {
      fsImpl.chmodSync(tempPath, 0o600);
    } else {
      const env = options.env || process.env;
      const identity = options.identity || (env.USERDOMAIN && env.USERNAME ? env.USERDOMAIN + '\\' + env.USERNAME : env.USERNAME);
      if (!identity) throw new Error('The current Windows user could not be identified.');
      const result = run('icacls', [tempPath, '/inheritance:r', '/grant:r', identity + ':(F)'], { encoding: 'utf8', windowsHide: true });
      if (result && result.error) throw new Error('Could not start icacls: ' + result.error.message);
      if (!result || result.status !== 0) throw new Error('Windows ACL hardening failed: ' + ((result && (result.stderr || result.stdout)) || 'icacls returned a failure status.'));
    }
    fsImpl.renameSync(tempPath, filePath);
    tempCreated = false;
    return filePath;
  } catch (error) {
    if (tempCreated) {
      try {
        if (fsImpl.existsSync(tempPath)) fsImpl.unlinkSync(tempPath);
      } catch (cleanupError) {
        throw new Error('Credential permissions could not be secured and temporary-file cleanup failed. Check and manually delete ' + tempPath + ' if it exists. Original error: ' + error.message + '. Cleanup error: ' + cleanupError.message);
      }
    }
    throw new Error('Could not securely save CLI credentials; the previous credential file was left untouched. ' + error.message);
  }
}

module.exports = { saveCliToken };
