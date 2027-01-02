'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function saveCliToken(token, filePath, options = {}) {
  if (!/^sdv_[a-f0-9]{64}$/i.test(token)) {
    throw new Error('Invalid token format. A DevMate CLI token should begin with sdv_.');
  }
  if (typeof filePath !== 'string' || !filePath) {
    throw new Error('A credential file path is required.');
  }

  const fsImpl = options.fs || fs;
  const platform = options.platform || process.platform;
  const run = options.spawnSync || spawnSync;

  fsImpl.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fsImpl.writeFileSync(filePath, JSON.stringify({ token }) + '\n', { mode: 0o600 });

  try {
    if (platform !== 'win32') {
      fsImpl.chmodSync(filePath, 0o600);
      return;
    }

    const identity = options.identity || (process.env.USERDOMAIN + '\\' + process.env.USERNAME);
    const result = run('icacls', [
      filePath,
      '/inheritance:r',
      '/grant:r',
      identity + ':(F)'
    ], { encoding: 'utf8', windowsHide: true });

    if (!result || result.error || result.status !== 0) {
      throw new Error('Windows ACL hardening did not complete successfully.');
    }
  } catch (error) {
    try {
      fsImpl.rmSync(filePath, { force: true });
    } catch (cleanupError) {
      throw new Error(
        'Could not secure CLI credentials and automatic cleanup failed. Remove ' + filePath + ' manually before continuing.',
        { cause: cleanupError }
      );
    }

    throw new Error(
      'Could not secure CLI credential file. The newly written file was removed. Use SIDDHI_API_TOKEN instead.',
      { cause: error }
    );
  }
}

module.exports = { saveCliToken };
