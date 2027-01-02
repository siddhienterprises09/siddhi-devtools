'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSmartFixEngine } = require('../bin/smart-fix');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devmate-smart-fix-'));

try {
  const engine = createSmartFixEngine();
  const target = path.join(root, 'sample.txt');
  fs.writeFileSync(target, 'Original content\n');

  // Preview is read-only and apply requires a separate approval.
  const preview = engine.preview(root, [
    { path: 'sample.txt', content: 'Updated content\n' }
  ]);
  assert.equal(preview.status, 'preview_ready');
  assert.equal(fs.readFileSync(target, 'utf8'), 'Original content\n');
  assert.throws(() => engine.apply(preview.previewId), /approval/i);

  // Approved apply verifies the write; rollback restores the original.
  engine.approve(preview.previewId);
  const applied = engine.apply(preview.previewId);
  assert.equal(applied.status, 'applied_and_verified');
  assert.equal(fs.readFileSync(target, 'utf8'), 'Updated content\n');
  const rolledBack = engine.rollback(applied.transactionId);
  assert.equal(rolledBack.status, 'rolled_back');
  assert.equal(fs.readFileSync(target, 'utf8'), 'Original content\n');

  // Partial rollback is retryable: already-restored files stay restored.
  const retryExisting = path.join(root, 'retry-existing.txt');
  fs.writeFileSync(retryExisting, 'Before retry\\n');
  const retryPreview = engine.preview(root, [
    { path: 'retry-created.txt', content: 'Created then removed\\n' },
    { path: 'retry-existing.txt', content: 'Applied then restored\\n' }
  ]);
  engine.approve(retryPreview.previewId);
  const retryApplied = engine.apply(retryPreview.previewId);
  const originalRenameSync = fs.renameSync;
  let failOnce = true;
  fs.renameSync = function (from, to) {
    if (failOnce && to === retryExisting) {
      failOnce = false;
      const error = new Error('Simulated restore interruption');
      error.code = 'EIO';
      throw error;
    }
    return originalRenameSync.apply(this, arguments);
  };
  try {
    assert.throws(() => engine.rollback(retryApplied.transactionId), /Simulated restore interruption/);
  } finally {
    fs.renameSync = originalRenameSync;
  }
  assert.equal(fs.existsSync(path.join(root, 'retry-created.txt')), false);
  assert.equal(fs.readFileSync(retryExisting, 'utf8'), 'Applied then restored\\n');
  assert.equal(engine.rollback(retryApplied.transactionId).status, 'rolled_back');
  assert.equal(fs.readFileSync(retryExisting, 'utf8'), 'Before retry\\n');

  // If apply fails and automatic restoration also fails, retain a retryable
  // recovery transaction instead of discarding the only backup snapshots.
  const recoveryFirst = path.join(root, 'recovery-first.txt');
  const recoverySecond = path.join(root, 'recovery-second.txt');
  fs.writeFileSync(recoveryFirst, 'First original\\n');
  fs.writeFileSync(recoverySecond, 'Second original\\n');
  const recoveryPreview = engine.preview(root, [
    { path: 'recovery-first.txt', content: 'First applied\\n' },
    { path: 'recovery-second.txt', content: 'Second proposed\\n' }
  ]);
  engine.approve(recoveryPreview.previewId);
  const recoveryRenameSync = fs.renameSync;
  let secondApplyFailed = false;
  let firstRestoreFailed = false;
  fs.renameSync = function (from, to) {
    if (!secondApplyFailed && to === recoverySecond) {
      secondApplyFailed = true;
      const error = new Error('Simulated apply interruption');
      error.code = 'EIO';
      throw error;
    }
    if (secondApplyFailed && !firstRestoreFailed && to === recoveryFirst) {
      firstRestoreFailed = true;
      const error = new Error('Simulated automatic restore interruption');
      error.code = 'EIO';
      throw error;
    }
    return recoveryRenameSync.apply(this, arguments);
  };
  let recoveryFailure;
  try {
    assert.throws(() => engine.apply(recoveryPreview.previewId), error => {
      recoveryFailure = error;
      return /Restoration errors: 1/.test(error.message) &&
        error.recoveryAvailable === true &&
        typeof error.transactionId === 'string';
    });
  } finally {
    fs.renameSync = recoveryRenameSync;
  }
  assert.equal(fs.readFileSync(recoveryFirst, 'utf8'), 'First applied\\n');
  assert.equal(fs.readFileSync(recoverySecond, 'utf8'), 'Second original\\n');
  assert.equal(engine.rollback(recoveryFailure.transactionId).status, 'rolled_back');
  assert.equal(fs.readFileSync(recoveryFirst, 'utf8'), 'First original\\n');
  assert.equal(fs.readFileSync(recoverySecond, 'utf8'), 'Second original\\n');

  // Dangling symlinks are not treated as absent files during preview.
  const danglingLink = path.join(root, 'dangling-link.txt');
  try {
    fs.symlinkSync(path.join(root, 'missing-link-target.txt'), danglingLink);
    assert.throws(
      () => engine.preview(root, [{ path: 'dangling-link.txt', content: 'must not follow link' }]),
      /symbolic link|target is not a regular file/i
    );
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES' && error.code !== 'ENOSYS') {
      throw error;
    }
  }

  // Per-user ownership: another account cannot approve, apply or roll back.
  const ownership = createSmartFixEngine();
  const ownedPreview = ownership.preview(root, [
    { path: 'sample.txt', content: 'Owned update\n' }
  ], 'user-a');
  assert.throws(() => ownership.approve(ownedPreview.previewId, 'user-b'), /not found/i);
  assert.throws(() => ownership.apply(ownedPreview.previewId, 'user-b'), /not found/i);
  ownership.approve(ownedPreview.previewId, 'user-a');
  const ownedApply = ownership.apply(ownedPreview.previewId, 'user-a');
  assert.throws(() => ownership.rollback(ownedApply.transactionId, 'user-b'), /not found/i);
  assert.equal(fs.readFileSync(target, 'utf8'), 'Owned update\n');
  ownership.rollback(ownedApply.transactionId, 'user-a');
  assert.equal(fs.readFileSync(target, 'utf8'), 'Original content\n');

  // Existing POSIX permission bits survive atomic apply and rollback.
  if (process.platform !== 'win32') {
    const privateTarget = path.join(root, 'private-mode.txt');
    fs.writeFileSync(privateTarget, 'Private original\\n', { mode: 0o600 });
    fs.chmodSync(privateTarget, 0o600);
    const privatePreview = engine.preview(root, [
      { path: 'private-mode.txt', content: 'Private updated\\n' }
    ]);
    engine.approve(privatePreview.previewId);
    const privateApplied = engine.apply(privatePreview.previewId);
    assert.equal(fs.statSync(privateTarget).mode & 0o777, 0o600);
    engine.rollback(privateApplied.transactionId);
    assert.equal(fs.statSync(privateTarget).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(privateTarget, 'utf8'), 'Private original\\n');
  }

  // Reject traversal and absolute paths before any write.
  assert.throws(
    () => engine.preview(root, [{ path: '../outside.txt', content: 'unsafe' }]),
    /invalid|absolute/i
  );
  assert.throws(
    () => engine.preview(root, [{ path: path.join(root, 'absolute.txt'), content: 'unsafe' }]),
    /absolute|invalid/i
  );

  // Detect changes made after preview rather than overwriting user edits.
  const stale = engine.preview(root, [
    { path: 'sample.txt', content: 'Proposed content\n' }
  ]);
  engine.approve(stale.previewId);
  fs.writeFileSync(target, 'User changed this file\n');
  assert.throws(() => engine.apply(stale.previewId), /modified since preview/i);
  assert.equal(fs.readFileSync(target, 'utf8'), 'User changed this file\n');

  // Rollback refuses to overwrite user edits made after apply.
  const conflict = engine.preview(root, [
    { path: 'sample.txt', content: 'DevMate update\n' }
  ]);
  engine.approve(conflict.previewId);
  const conflictApplied = engine.apply(conflict.previewId);
  fs.writeFileSync(target, 'User edit after apply\n');
  assert.throws(
    () => engine.rollback(conflictApplied.transactionId),
    /changed after apply/i
  );
  assert.equal(fs.readFileSync(target, 'utf8'), 'User edit after apply\n');

  // Expired previews cannot be approved or applied.
  const expiring = createSmartFixEngine({ previewTTL: 1 });
  const expired = expiring.preview(root, [
    { path: 'sample.txt', content: 'Expired proposal\n' }
  ]);
  const waitUntilExpired = Date.now() + 5;
  while (Date.now() < waitUntilExpired) {}
  assert.throws(() => expiring.approve(expired.previewId), /expired/i);
  assert.equal(fs.readFileSync(target, 'utf8'), 'User edit after apply\n');

  // A newly created file is also removed by a verified rollback.
  const create = engine.preview(root, [
    { path: 'new-file.txt', content: 'Created by DevMate\n' }
  ]);
  engine.approve(create.previewId);
  const created = engine.apply(create.previewId);
  assert.equal(fs.readFileSync(path.join(root, 'new-file.txt'), 'utf8'), 'Created by DevMate\n');
  engine.rollback(created.transactionId);
  assert.equal(fs.existsSync(path.join(root, 'new-file.txt')), false);

  // Outstanding preview count is bounded; expired entries are swept on new work.
  const capped = createSmartFixEngine({ maxPreviews: 1, maxAppliedTransactions: 1, maxRetainedBytes: 1024, previewTTL: 1 });
  const cappedOne = capped.preview(root, [{ path: 'sample.txt', content: 'One\n' }]);
  assert.throws(
    () => capped.preview(root, [{ path: 'sample.txt', content: 'Two\n' }]),
    /preview capacity/i
  );
  const waitForCapExpiry = Date.now() + 5;
  while (Date.now() < waitForCapExpiry) {}
  const cappedTwo = capped.preview(root, [{ path: 'sample.txt', content: 'Two\n' }]);
  assert.throws(() => capped.approve(cappedOne.previewId), /not found|expired/i);
  capped.approve(cappedTwo.previewId);
  const cappedApplied = capped.apply(cappedTwo.previewId);
  assert.throws(
    () => {
      const next = capped.preview(root, [{ path: 'sample.txt', content: 'Three\n' }]);
      capped.approve(next.previewId);
      capped.apply(next.previewId);
    },
    /rollback capacity/i
  );
  capped.rollback(cappedApplied.transactionId);

  const byteCapped = createSmartFixEngine({ maxRetainedBytes: 8 });
  assert.throws(
    () => byteCapped.preview(root, [{ path: 'sample.txt', content: 'Content exceeds cap\n' }]),
    /retained-data limit/i
  );

  console.log('Smart Fix safety and rollback tests passed.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
