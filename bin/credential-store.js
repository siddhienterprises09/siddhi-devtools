'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function saveCliToken(token, filePath, options = {}) {
  if (typeof token !== 'string' || !/^sdv_[a-f0-9]{64}$/i.test(token)) throw new Error('Invalid token format. A DevMate CLI token should begin with sdv_.');
  if (typeof filePath !== 'string' || !filePath) throw new Error('A credential file path is required.');
  const fsImpl = options.fs || fs;
  const platform = options.platform || process.platform;
  const run = options.spawnSync || spawnSync;
  let written = false;

  try {
    fsImpl.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    fsImpl.writeFileSync(filePath, JSON.stringify({ token }) + '\n', { mode: 0o600, flag: 'w' });
    written = true;
    if (platform !== 'win32') { fsImpl.chmodSync(filePath, 0o600); return filePath; }
    const identity = options.identity || ((options.env || process.env).USERDOMAIN + '\\' + (options.env || process.env).USERNAME);
    if (!identity || identity === 'undefined\\undefined') throw new Error('The current Windows user could not be identified.');
    const result = run('icacls', [filePath, '/inheritance:r', '/grant:r', identity + ':(F)'], { encoding: 'utf8', windowsHide: true });
    if (result && result.error) throw new Error('Could not start icacls: ' + result.error.message);
    if (!result || result.status !== 0) throw new Error('Windows ACL hardening failed: ' + ((result && (result.stderr || result.stdout)) || 'icacls returned a failure status.'));
    return filePath;
  } catch (error) {
    if (written) {
      try { fsImpl.unlinkSync(filePath); }
      catch (cleanupError) { throw new Error('Credential permissions could not be secured and automatic cleanup failed. Manually delete ' + filePath + '. Original error: ' + error.message + '. Cleanup error: ' + cleanupError.message); }
    }
    throw new Error('Could not securely save CLI credentials; the newly written file was removed. ' + error.message);
  }
}

module.exports = { saveCliToken };
