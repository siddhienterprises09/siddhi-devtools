'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { saveCliToken } = require('../bin/credential-store');

const token = 'sdv_' + 'a'.repeat(64);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'devmate-credential-store-'));
const file = path.join(home, 'credentials.json');
let winHome;

try {
  assert.throws(() => saveCliToken('not-a-token', file), /Invalid token format/);
  assert.equal(fs.existsSync(file), false);

  fs.writeFileSync(file, JSON.stringify({ token: 'previous-token' }));
  const result = saveCliToken(token, file);
  assert.equal(result, file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { token });
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(home).mode & 0o777, 0o700);
  }
  console.log('PASS: credential save atomically replaces the prior file with restrictive permissions');

  const collision = file + '.tmp-' + 'b'.repeat(32);
  fs.writeFileSync(collision, 'keep me');
  assert.throws(() => saveCliToken(token, file, {
    randomBytes: () => Buffer.from('b'.repeat(32), 'hex')
  }), /EEXIST/);
  assert.equal(fs.readFileSync(collision, 'utf8'), 'keep me');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { token });
  fs.unlinkSync(collision);
  console.log('PASS: exclusive-create collision does not delete an unowned temporary path');

  winHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devmate-credential-win-'));
  const winFile = path.join(winHome, 'credentials.json');
  fs.writeFileSync(winFile, JSON.stringify({ token: 'previous-token' }));
  const fail = () => ({ status: 1, stderr: 'Access is denied.' });
  assert.throws(() => saveCliToken(token, winFile, {
    platform: 'win32', identity: 'TEST\\user', spawnSync: fail
  }), /previous credential file was left untouched/);
  assert.deepEqual(JSON.parse(fs.readFileSync(winFile, 'utf8')), { token: 'previous-token' });
  assert.deepEqual(fs.readdirSync(winHome), ['credentials.json']);
  console.log('PASS: simulated Windows ACL failure removes owned temporary file and preserves prior credentials');

  assert.throws(() => saveCliToken(token, winFile, {
    platform: 'win32', identity: 'TEST\\user',
    spawnSync: () => ({ status: null, error: new Error('icacls unavailable') })
  }), /previous credential file was left untouched/);
  assert.deepEqual(fs.readdirSync(winHome), ['credentials.json']);
  console.log('PASS: simulated icacls spawn failure cleans up only the owned temporary file');

  const successFile = path.join(winHome, 'successful.json');
  let successAclCalls = 0;
  saveCliToken(token, successFile, {
    platform: 'win32', identity: 'TEST\\\\user',
    spawnSync: () => { successAclCalls++; return { status: 0, stdout: '' }; }
  });
  assert.equal(successAclCalls, 5, 'directory ACL grant/removal/verification and empty-file hardening/verification must all complete before writing');
  assert.deepEqual(JSON.parse(fs.readFileSync(successFile, 'utf8')), { token });
  console.log('PASS: simulated Windows ACL hardening completes before credential bytes are written');

  const collisionPath = winFile + '.tmp-' + 'c'.repeat(32);
  fs.writeFileSync(collisionPath, 'do not delete');
  assert.throws(() => saveCliToken(token, winFile, {
    platform: 'win32', identity: 'TEST\\user',
    randomBytes: () => Buffer.from('c'.repeat(32), 'hex'),
    spawnSync: () => ({ status: 0, stdout: '' })
  }), /EEXIST/);
  assert.equal(fs.readFileSync(collisionPath, 'utf8'), 'do not delete');
  fs.unlinkSync(collisionPath);
  console.log('PASS: simulated Windows exclusive-create collision preserves an existing path');
} finally {
  fs.rmSync(home, { recursive: true, force: true });
  if (typeof winHome !== 'undefined') fs.rmSync(winHome, { recursive: true, force: true });
}

console.log('All credential-store tests passed.');
