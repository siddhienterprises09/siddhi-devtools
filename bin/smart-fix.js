
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function createSmartFixEngine(options = {}) {
  const previews = new Map();
  const applied = new Map();

  const MAX_FILES = options.maxFiles || 20;
  const MAX_FILE_SIZE = options.maxFileSize || 1024 * 1024;
  const PREVIEW_TTL = options.previewTTL || 10 * 60 * 1000;

  function hash(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
  }

  function token() {
    return crypto.randomBytes(32).toString('hex');
  }

  function resolveSafe(root, relativePath) {
    const project = path.resolve(root);
    const target = path.resolve(project, relativePath);

    if (
      target === project ||
      !target.startsWith(project + path.sep)
    ) {
      throw new Error('Invalid file path');
    }

    let current = project;
    const parts = path.relative(project, target).split(path.sep);

    for (let i = 0; i < parts.length - 1; i++) {
      current = path.join(current, parts[i]);

      if (fs.existsSync(current)) {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink()) {
          throw new Error('Symbolic links are not allowed');
        }
      }
    }

    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
      throw new Error('Symbolic links are not allowed');
    }

    return target;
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

      if (path.isAbsolute(change.path)) {
        throw new Error('Absolute paths are not allowed');
      }

      if (change.path.split(/[\\/]/).includes('..')) {
        throw new Error('Parent directory traversal is not allowed');
      }

      const normalized = path.normalize(change.path);

      if (seen.has(normalized)) {
        throw new Error('Duplicate file path: ' + normalized);
      }

      seen.add(normalized);

      if (Buffer.byteLength(change.content, 'utf8') > MAX_FILE_SIZE) {
        throw new Error('File too large: ' + normalized);
      }
    }
  }

  function preview(root, changes) {
    validateChanges(changes);

    const project = path.resolve(root);

    if (!fs.existsSync(project) || !fs.statSync(project).isDirectory()) {
      throw new Error('Project directory not found');
    }

    const files = changes.map(change => {
      const target = resolveSafe(project, change.path);
      const exists = fs.existsSync(target);

      if (exists && !fs.statSync(target).isFile()) {
        throw new Error('Target is not a regular file: ' + change.path);
      }

      const original = exists ? fs.readFileSync(target) : null;

      if (original && original.length > MAX_FILE_SIZE) {
        throw new Error('Existing file too large: ' + change.path);
      }

      const proposed = Buffer.from(change.content, 'utf8');

      return {
        path: change.path,
        exists,
        beforeHash: original ? hash(original) : null,
        afterHash: hash(proposed),
        before: original ? original.toString('utf8') : null,
        after: change.content
      };
    });

    const id = token();

    previews.set(id, {
      root: project,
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

  function approve(previewId) {
    const item = previews.get(previewId);

    if (!item) throw new Error('Preview not found or expired');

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

  function apply(previewId) {
    const item = previews.get(previewId);

    if (!item) throw new Error('Preview not found');

    if (!item.approved) {
      throw new Error('Explicit approval is required');
    }

    if (Date.now() - item.createdAt > PREVIEW_TTL) {
      previews.delete(previewId);
      throw new Error('Preview expired');
    }

    // Recheck every file before changing anything.
    for (const file of item.files) {
      const target = resolveSafe(item.root, file.path);
      const exists = fs.existsSync(target);

      if (exists !== file.exists) {
        throw new Error('File changed since preview: ' + file.path);
      }

      const current = exists ? fs.readFileSync(target) : null;
      const currentHash = current ? hash(current) : null;

      if (currentHash !== file.beforeHash) {
        throw new Error('File modified since preview: ' + file.path);
      }
    }

    const transactionId = token();
    const backups = [];
    const written = [];

    try {
      for (const file of item.files) {
        const target = resolveSafe(item.root, file.path);
        const directory = path.dirname(target);

        fs.mkdirSync(directory, { recursive: true });

        const original = file.exists
          ? fs.readFileSync(target)
          : null;

        const temp = path.join(
          directory,
          '.devmate-' + crypto.randomBytes(12).toString('hex') + '.tmp'
        );

        fs.writeFileSync(temp, file.after, {
          encoding: 'utf8',
          flag: 'wx'
        });

        if (original) {
          backups.push({
            path: file.path,
            content: original,
            appliedHash: file.afterHash
          });
        } else {
          backups.push({
            path: file.path,
            content: null,
            appliedHash: file.afterHash
          });
        }

        fs.renameSync(temp, target);
        written.push(file.path);
      }

      // Verify every resulting file.
      for (const file of item.files) {
        const target = resolveSafe(item.root, file.path);
        const actual = fs.readFileSync(target);

        if (hash(actual) !== file.afterHash) {
          throw new Error('Verification failed: ' + file.path);
        }
      }

      applied.set(transactionId, {
        root: item.root,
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
      // Best-effort restoration if any write or verification fails.
      for (const backup of backups.reverse()) {
        try {
          const target = resolveSafe(item.root, backup.path);

          if (backup.content === null) {
            if (fs.existsSync(target)) fs.unlinkSync(target);
          } else {
            fs.writeFileSync(target, backup.content);
          }
        } catch (_) {
          // Preserve original error; report rollback failure below.
        }
      }

      throw new Error(
        'Apply failed; automatic restoration was attempted. ' +
        error.message
      );
    }
  }

  function rollback(transactionId) {
    const transaction = applied.get(transactionId);

    if (!transaction) {
      throw new Error('Rollback transaction not found');
    }

    // Do not overwrite files changed after the fix was applied.
    for (const backup of transaction.backups) {
      const target = resolveSafe(transaction.root, backup.path);

      if (!fs.existsSync(target)) {
        throw new Error('File missing; rollback stopped: ' + backup.path);
      }

      const current = fs.readFileSync(target);

      if (hash(current) !== backup.appliedHash) {
        throw new Error(
          'File changed after apply; rollback stopped: ' + backup.path
        );
      }
    }

    for (const backup of transaction.backups) {
      const target = resolveSafe(transaction.root, backup.path);

      if (backup.content === null) {
        fs.unlinkSync(target);
      } else {
        fs.writeFileSync(target, backup.content);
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
