
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { checkUndefinedIdentifiers } = require('./ai-patch');

function createSmartFixEngine(options = {}) {
  const previews = new Map();
  const applied = new Map();

  const MAX_FILES = options.maxFiles || 20;
  const MAX_FILE_SIZE = options.maxFileSize || 1024 * 1024;
  const PREVIEW_TTL = options.previewTTL || 10 * 60 * 1000;
  const MAX_PREVIEWS = options.maxPreviews || 20;
  const MAX_APPLIED_TRANSACTIONS = options.maxAppliedTransactions || 20;
  const MAX_RETAINED_BYTES = options.maxRetainedBytes || 64 * 1024 * 1024;

  function cleanupExpiredPreviews(now = Date.now()) {
    for (const [id, item] of previews) {
      if (now - item.createdAt > PREVIEW_TTL) previews.delete(id);
    }
  }

  function retainedBytes() {
    let total = 0;
    for (const item of previews.values()) {
      for (const file of item.files) {
        total += Buffer.byteLength(file.before || '', 'utf8');
        total += Buffer.byteLength(file.after, 'utf8');
      }
    }
    for (const item of applied.values()) {
      for (const backup of item.backups) {
        total += backup.content ? Buffer.byteLength(backup.content, 'utf8') : 0;
      }
    }
    return total;
  }


  function hash(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
  }

  // lstatSync detects dangling symlinks; existsSync does not.
  function lstatOrNull(target) {
    try {
      return fs.lstatSync(target);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  function token() {
    return crypto.randomBytes(32).toString('hex');
  }

  function validateChanges(changes) {
    if (!Array.isArray(changes) || changes.length === 0) {
      throw new Error('No changes supplied');
    }

    if (changes.length > MAX_FILES) {
      throw new Error('Too many files in one fix');
    }

    const seen = new Set();

    for (const change of changes) {
      if (
        !change ||
        typeof change.path !== 'string' ||
        typeof change.content !== 'string'
      ) {
        throw new Error('Each change requires path and text content');
      }

      const filePath = change.path;

      if (!filePath || filePath.trim() !== filePath) {
        throw new Error('Invalid file path');
      }

      if (
        path.isAbsolute(filePath) ||
        /^[a-zA-Z]:/.test(filePath) ||
        /^[\\/]/.test(filePath) ||
        filePath.includes(':')
      ) {
        throw new Error('Absolute, drive-relative or ADS paths are not allowed');
      }

      if (/[\x00-\x1f<>:"|?*]/.test(filePath)) {
        throw new Error('Invalid Windows path characters');
      }

      const parts = filePath.split(/[\\/]/);

      for (const part of parts) {
        if (
          !part ||
          part === '.' ||
          part === '..' ||
          /[. ]$/.test(part) ||
          /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part)
        ) {
          throw new Error('Invalid or reserved Windows path component');
        }
      }

      const normalized = path.normalize(filePath).toLowerCase();

      if (seen.has(normalized)) {
        throw new Error('Duplicate file path: ' + filePath);
      }

      seen.add(normalized);

      if (Buffer.byteLength(change.content, 'utf8') > MAX_FILE_SIZE) {
        throw new Error('File too large: ' + filePath);
      }
    }
  }

  function checkRoot(root) {
    const project = path.resolve(root);

    if (!fs.existsSync(project)) {
      throw new Error('Project directory not found');
    }

    const stat = fs.lstatSync(project);

    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(
        'Project root must be a real directory; symbolic links are not allowed'
      );
    }

    return project;
  }

  function resolveSafe(root, relativePath) {
    const project = checkRoot(root);

    if (typeof relativePath !== 'string' || !relativePath) {
      throw new Error('Invalid file path');
    }

    const target = path.resolve(project, relativePath);

    if (
      target === project ||
      !target.startsWith(project + path.sep)
    ) {
      throw new Error('Invalid file path');
    }

    const parts = path.relative(project, target).split(path.sep);
    let current = project;

    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);

      const stat = lstatOrNull(current);

      if (stat) {
        if (stat.isSymbolicLink()) {
          throw new Error('Symbolic links are not allowed');
        }

        if (i < parts.length - 1 && !stat.isDirectory()) {
          throw new Error('Parent path is not a directory');
        }
      }
    }

    return target;
  }

  function ensureSafeDirectory(root, relativePath) {
    const project = checkRoot(root);
    const parent = path.dirname(relativePath);

    if (parent === '.') {
      return project;
    }

    let current = project;

    for (const part of parent.split(/[\\/]/)) {
      current = path.join(current, part);

      try {
        fs.mkdirSync(current);
      } catch (error) {
        if (error.code !== 'EEXIST') {
          throw error;
        }
      }

      const stat = fs.lstatSync(current);

      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error('Unsafe parent directory detected');
      }
    }

    return current;
  }

  function preview(root, changes, userId = 'local') {
    cleanupExpiredPreviews();
    validateChanges(changes);

    const project = checkRoot(root);

    const files = changes.map(change => {
      const target = resolveSafe(project, change.path);
      const originalStat = lstatOrNull(target);
      const exists = originalStat !== null;

      if (exists && (!originalStat.isFile() || originalStat.isSymbolicLink())) {
        throw new Error('Target is not a regular file: ' + change.path);
      }

      const original = exists ? fs.readFileSync(target) : null;

      if (original && original.length > MAX_FILE_SIZE) {
        throw new Error('Existing file too large: ' + change.path);
      }

      const extension = require('path').extname(change.path).toLowerCase();
      if (['.js', '.cjs', '.mjs'].includes(extension)) {
        checkUndefinedIdentifiers(change.content, change.path);
      }

      const proposed = Buffer.from(change.content, 'utf8');

      return {
        path: change.path,
        exists,
        beforeHash: original ? hash(original) : null,
        beforeMode: originalStat ? (originalStat.mode & 0o7777) : null,
        afterHash: hash(proposed),
        before: original ? original.toString('utf8') : null,
        after: change.content
      };
    });

    const previewBytes = files.reduce((total, file) =>
      total + Buffer.byteLength(file.before || '', 'utf8') + Buffer.byteLength(file.after, 'utf8'), 0);
    if (previews.size >= MAX_PREVIEWS) {
      throw new Error('Preview capacity reached; apply or discard an existing preview first');
    }
    if (retainedBytes() + previewBytes > MAX_RETAINED_BYTES) {
      throw new Error('Smart Fix retained-data limit reached; roll back or clear existing work before creating another preview');
    }

    const id = token();

    previews.set(id, {
      root: project,
      userId,
      files,
      createdAt: Date.now(),
      approved: false
    });

    return {
      previewId: id,
      status: 'preview_ready',
      files: files.map(file => ({
        path: file.path,
        action: file.exists ? 'modify' : 'create',
        before: file.before,
        after: file.after
      })),
      requiresApproval: true,
      filesChanged: 0
    };
  }

  function approve(previewId, userId = 'local') {
    cleanupExpiredPreviews();
    const item = previews.get(previewId);

    if (!item || item.userId !== userId) {
      throw new Error('Preview not found or expired');
    }

    if (Date.now() - item.createdAt > PREVIEW_TTL) {
      previews.delete(previewId);
      throw new Error('Preview expired; create a new preview');
    }

    item.approved = true;

    return {
      previewId,
      status: 'approved',
      message: 'Approval recorded. Apply must be called separately.'
    };
  }

  function atomicWrite(target, content, mode = null) {
    const directory = path.dirname(target);

    const temp = path.join(
      directory,
      '.devmate-' + crypto.randomBytes(16).toString('hex') + '.tmp'
    );

    try {
      fs.writeFileSync(temp, content, { flag: 'wx' });
      if (mode !== null && process.platform !== 'win32') {
        fs.chmodSync(temp, mode & 0o7777);
      }
      fs.renameSync(temp, target);
    } catch (error) {
      try {
        if (fs.existsSync(temp)) {
          fs.unlinkSync(temp);
        }
      } catch (_) {}

      throw error;
    }
  }

  function apply(previewId, userId = 'local') {
    cleanupExpiredPreviews();
    const item = previews.get(previewId);

    if (!item || item.userId !== userId) {
      throw new Error('Preview not found');
    }

    if (!item.approved) {
      throw new Error('Explicit approval is required');
    }

    if (Date.now() - item.createdAt > PREVIEW_TTL) {
      previews.delete(previewId);
      throw new Error('Preview expired');
    }

    checkRoot(item.root);
    const backupBytes = item.files.reduce((total, file) =>
      total + Buffer.byteLength(file.before || '', 'utf8'), 0);
    if (applied.size >= MAX_APPLIED_TRANSACTIONS) {
      throw new Error('Rollback capacity reached; complete an existing rollback before applying another fix');
    }
    if (retainedBytes() + backupBytes > MAX_RETAINED_BYTES) {
      throw new Error('Rollback snapshot memory limit reached; complete existing rollbacks before applying this fix');
    }


    // Verify every file before making any changes.
    for (const file of item.files) {
      const target = resolveSafe(item.root, file.path);
      const exists = fs.existsSync(target);

      if (exists !== file.exists) {
        throw new Error('File changed since preview: ' + file.path);
      }

      const current = exists ? fs.readFileSync(target) : null;
      const currentHash = current ? hash(current) : null;
      const currentMode = exists ? (fs.lstatSync(target).mode & 0o7777) : null;

      if (currentHash !== file.beforeHash || currentMode !== file.beforeMode) {
        throw new Error('File modified since preview: ' + file.path);
      }
    }

    const transactionId = token();
    const backups = [];
    const written = [];

    try {
      for (const file of item.files) {
        ensureSafeDirectory(item.root, file.path);

        const target = resolveSafe(item.root, file.path);
        const exists = fs.existsSync(target);

        // Recheck immediately before writing.
        if (exists !== file.exists) {
          throw new Error('File changed before write: ' + file.path);
        }

        const originalStat = exists ? fs.lstatSync(target) : null;
        const original = exists ? fs.readFileSync(target) : null;
        const originalMode = originalStat ? (originalStat.mode & 0o7777) : null;

        if (
          (original ? hash(original) : null) !== file.beforeHash ||
          originalMode !== file.beforeMode
        ) {
          throw new Error('File modified before write: ' + file.path);
        }

        backups.push({
          path: file.path,
          content: original,
          mode: originalMode,
          appliedHash: file.afterHash
        });

        atomicWrite(target, file.after, file.beforeMode);
        written.push(file.path);
      }

      for (const file of item.files) {
        const target = resolveSafe(item.root, file.path);
        const actual = fs.readFileSync(target);

        const actualMode = fs.lstatSync(target).mode & 0o7777;
        if (hash(actual) !== file.afterHash ||
            (file.beforeMode !== null && actualMode !== file.beforeMode)) {
          throw new Error('Verification failed: ' + file.path);
        }
      }

      applied.set(transactionId, {
        root: item.root,
        userId: item.userId,
        backups,
        createdAt: Date.now()
      });

      previews.delete(previewId);

      return {
        transactionId,
        status: 'applied_and_verified',
        filesChanged: written.length,
        files: written
      };
    } catch (error) {
      let restorationErrors = 0;

      for (const backup of backups.slice().reverse()) {
        try {
          const target = resolveSafe(item.root, backup.path);

          if (backup.content === null) {
            if (fs.existsSync(target)) {
              fs.unlinkSync(target);
            }
          } else {
            atomicWrite(target, backup.content, backup.mode);
          }
        } catch (_) {
          restorationErrors++;
        }
      }

      if (restorationErrors > 0) {
        // Preserve the original snapshots so the existing guarded rollback
        // path can retry recovery instead of losing the only recovery data.
        applied.set(transactionId, {
          root: item.root,
          userId: item.userId,
          backups,
          createdAt: Date.now()
        });
      }

      const failure = new Error(
        'Apply failed; automatic restoration attempted. ' +
        'Restoration errors: ' + restorationErrors + '. ' +
        (restorationErrors > 0
          ? 'Retry recovery with transaction ' + transactionId + '. '
          : '') +
        error.message
      );

      if (restorationErrors > 0) {
        failure.transactionId = transactionId;
        failure.recoveryAvailable = true;
      }

      throw failure;
    }
  }

  function rollback(transactionId, userId = 'local') {
    const transaction = applied.get(transactionId);

    if (!transaction || transaction.userId !== userId) {
      throw new Error('Rollback transaction not found');
    }

    checkRoot(transaction.root);

    // Preflight every path before changing anything. A missing file is
    // accepted only when its original state was also missing.
    const states = transaction.backups.map(backup => {
      const target = resolveSafe(transaction.root, backup.path);
      const stat = lstatOrNull(target);

      if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
        throw new Error('Unsafe rollback target: ' + backup.path);
      }

      const current = stat ? fs.readFileSync(target) : null;
      const currentHash = current === null ? null : hash(current);
      const beforeHash = backup.content === null ? null : hash(backup.content);

      const alreadyRestored = backup.content === null
        ? stat === null
        : stat !== null && currentHash === beforeHash;
      const stillApplied = stat !== null && currentHash === backup.appliedHash;

      if (!alreadyRestored && !stillApplied) {
        throw new Error(
          'File changed after apply; rollback stopped: ' + backup.path
        );
      }

      return { backup, target, alreadyRestored };
    });

    // Restore only files still in their applied state. Keep the transaction
    // until every file is restored so a partial failure can be retried.
    for (const state of states) {
      if (state.alreadyRestored) continue;

      const { backup, target } = state;
      const stat = lstatOrNull(target);

      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('Unsafe or missing rollback target: ' + backup.path);
      }

      if (hash(fs.readFileSync(target)) !== backup.appliedHash) {
        throw new Error(
          'File changed before rollback restore: ' + backup.path
        );
      }

      if (backup.content === null) {
        fs.unlinkSync(target);
      } else {
        atomicWrite(target, backup.content, backup.mode);
      }

      const restoredStat = lstatOrNull(target);

      if (backup.content === null) {
        if (restoredStat !== null) {
          throw new Error('Rollback verification failed: ' + backup.path);
        }
      } else {
        if (
          !restoredStat ||
          restoredStat.isSymbolicLink() ||
          !restoredStat.isFile() ||
          hash(fs.readFileSync(target)) !== hash(backup.content)
        ) {
          throw new Error('Rollback verification failed: ' + backup.path);
        }
      }
    }

    applied.delete(transactionId);

    return {
      transactionId,
      status: 'rolled_back',
      filesRestored: transaction.backups.length
    };
  }

  return {
    preview,
    approve,
    apply,
    rollback
  };
}

module.exports = { createSmartFixEngine };
