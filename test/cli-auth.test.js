'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const auth = require('../auth');

async function run() {
  const calls = [];
  const pool = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes('INSERT INTO api_tokens')) return { rows: [], rowCount: 1 };
      if (sql.includes('UPDATE api_tokens t')) {
        return { rows: [{ id: '7', email: 'cli-test@example.com', role: 'user', token_id: '3' }], rowCount: 1 };
      }
      if (sql.includes('UPDATE api_tokens SET revoked_at')) return { rows: [{ id: '3' }], rowCount: 1 };
      throw new Error('Unexpected SQL: ' + sql);
    }
  };

  const issued = await auth.createCliToken(pool, { id: '7' }, 'Phase 4 test');
  assert.match(issued.token, /^sdv_[a-f0-9]{64}$/);
  assert.ok(issued.expiresAt instanceof Date);
  assert.ok(issued.expiresAt.getTime() > Date.now());

  const insert = calls.find(item => item.sql.includes('INSERT INTO api_tokens'));
  const expectedHash = crypto.createHash('sha256').update(issued.token).digest('hex');
  assert.equal(insert.values[1], expectedHash);
  assert.notEqual(insert.values[1], issued.token);
  assert.equal(insert.values[2], issued.token.slice(0, 12));
  console.log('PASS: CLI token is random, time-limited, and only its SHA-256 hash is stored');

  const current = await auth.currentCliUser(pool, {
    headers: { authorization: 'Bearer ' + issued.token }
  });
  assert.equal(current.email, 'cli-test@example.com');
  const lookup = calls.find(item => item.sql.includes('UPDATE api_tokens t'));
  assert.equal(lookup.values[0], expectedHash);
  assert.match(lookup.sql, /revoked_at IS NULL/);
  assert.match(lookup.sql, /expires_at > NOW\(\)/);
  console.log('PASS: CLI identity lookup rejects expired and revoked tokens');

  const invalid = await auth.currentCliUser(pool, {
    headers: { authorization: 'Bearer malformed' }
  });
  assert.equal(invalid, null);
  console.log('PASS: Malformed bearer tokens are rejected');

  const revoked = await auth.revokeCliToken(pool, {
    headers: { authorization: 'Bearer ' + issued.token }
  });
  assert.equal(revoked.status, 200);
  const revoke = calls.find(item => item.sql.includes('UPDATE api_tokens SET revoked_at'));
  assert.equal(revoke.values[0], expectedHash);
  assert.match(revoke.sql, /revoked_at IS NULL/);
  assert.match(revoke.sql, /expires_at > NOW\(\)/);
  console.log('PASS: CLI logout revokes the server-side token');

  const missing = await auth.revokeCliToken(pool, { headers: {} });
  assert.equal(missing.status, 401);
  console.log('PASS: Revocation requires a valid bearer token');

  let dbCalls = 0;
  const invalidPool = { async query() { dbCalls++; throw new Error('must not query'); } };
  await assert.rejects(
    auth.createCliToken(invalidPool, null),
    /Authenticated user is required/
  );
  assert.equal(dbCalls, 0);
  console.log('PASS: Token creation requires an authenticated user before database access');


  // Credential persistence must remove a token file if Windows ACL hardening fails.
  const credentialStore = require('../bin/credential-store');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devmate-cli-auth-'));
  const credentialFile = path.join(tempHome, 'credentials.json');
  const validToken = 'sdv_' + 'a'.repeat(64);
  try {
    fs.writeFileSync(credentialFile, JSON.stringify({ token: 'previous-valid-token' }));
    assert.throws(() => credentialStore.saveCliToken(validToken, credentialFile, {
      platform: 'win32', identity: 'TEST\\user',
      spawnSync: () => ({ status: 1, stderr: 'Access is denied.' })
    }), /previous credential file was left untouched/);
    assert.deepEqual(JSON.parse(fs.readFileSync(credentialFile, 'utf8')), { token: 'previous-valid-token' });
    assert.deepEqual(fs.readdirSync(tempHome), ['credentials.json']);
    console.log('PASS: Windows ACL failure removes temporary file and preserves prior credentials');

    assert.throws(() => credentialStore.saveCliToken(validToken, credentialFile, {
      platform: 'win32', identity: 'TEST\\user',
      spawnSync: () => ({ status: null, error: new Error('spawn icacls ENOENT') })
    }), /previous credential file was left untouched/);
    assert.deepEqual(JSON.parse(fs.readFileSync(credentialFile, 'utf8')), { token: 'previous-valid-token' });
    assert.deepEqual(fs.readdirSync(tempHome), ['credentials.json']);
    console.log('PASS: icacls spawn failure removes temporary file and preserves prior credentials');

    credentialStore.saveCliToken(validToken, credentialFile, {
      platform: 'win32', identity: 'TEST\\user',
      spawnSync: () => ({ status: 0, stdout: '' })
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(credentialFile, 'utf8')), { token: validToken });
    console.log('PASS: Successful Windows ACL hardening preserves the credential file');

    const collisionPath = credentialFile + '.tmp-' + Buffer.from('b'.repeat(16)).toString('hex');
    fs.writeFileSync(collisionPath, 'do not delete');
    assert.throws(() => credentialStore.saveCliToken(validToken, credentialFile, {
      platform: 'win32',
      identity: 'TEST\\\\user',
      randomBytes: () => Buffer.from('b'.repeat(16)),
      spawnSync: () => ({ status: 0, stdout: '' })
    }), /EEXIST/);
    assert.equal(fs.readFileSync(collisionPath, 'utf8'), 'do not delete');
    fs.unlinkSync(collisionPath);
    console.log('PASS: Exclusive-create collision never deletes a pre-existing temporary path');
  } finally {
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
  console.log('All CLI authentication tests passed.');
}

run().catch(error => {
  console.error('CLI AUTH TEST FAILED:', error);
  process.exitCode = 1;
});
