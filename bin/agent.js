
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HOST = '127.0.0.1';
const PORT = 4177;
const ALLOWED_ORIGIN = 'https://devmate-siddhi.onrender.com';
const TOKEN = crypto.randomBytes(32).toString('hex');

const previews = new Map();
const rollbacks = new Map();

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function send(res, status, data, origin) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...(origin === ALLOWED_ORIGIN ? {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Private-Network': 'true',
      'Vary': 'Origin'
    } : {})
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 100000) {
        reject(new Error('Request too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getProject(projectPath) {
  if (typeof projectPath !== 'string' || !path.isAbsolute(projectPath)) {
    throw new Error('Enter a valid absolute project path.');
  }

  const root = fs.realpathSync(projectPath);
  if (!fs.statSync(root).isDirectory()) {
    throw new Error('Project path is not a directory.');
  }

  const file = path.join(root, 'package.json');

  if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) {
    throw new Error('A regular package.json file was not found.');
  }

  return { root, file };
}

function makeProposal(original) {
  const pkg = JSON.parse(original);

  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw new Error('Invalid package.json structure.');
  }

  pkg.scripts = pkg.scripts || {};

  if (pkg.scripts.test) {
    throw new Error('A test script already exists. No change required.');
  }

  pkg.scripts.test = 'node --test';

  return JSON.stringify(pkg, null, 2) + '\n';
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;

  if (origin && origin !== ALLOWED_ORIGIN) {
    return send(res, 403, { error: 'Origin not allowed.' });
  }

  if (req.method === 'OPTIONS') {
    if (origin !== ALLOWED_ORIGIN) {
      return send(res, 403, { error: 'Origin not allowed.' });
    }
    res.writeHead(204, {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin'
    });
    return res.end();
  }

  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    return send(res, 401, { error: 'Unauthorized.' }, origin);
  }

  try {
    if (req.method === 'GET' && req.url === '/api/health') {
      return send(res, 200, {
        status: 'online',
        service: 'DevMate Local Agent',
        version: '1.7.2'
      }, origin);
    }

    if (req.method !== 'POST') {
      return send(res, 404, { error: 'Route not found.' }, origin);
    }

    const body = await readBody(req);

    if (req.url === '/api/preview') {
      const { root, file } = getProject(body.projectPath);
      const original = fs.readFileSync(file, 'utf8');
      const proposed = makeProposal(original);
      const id = crypto.randomUUID();

      previews.set(id, {
        file,
        original,
        proposed,
        originalHash: hash(original),
        expires: Date.now() + 5 * 60 * 1000
      });

      return send(res, 200, {
        previewId: id,
        expiresInSeconds: 300,
        changes: [{
          file: 'package.json',
          action: 'Add test script',
          before: JSON.parse(original).scripts?.test || null,
          after: 'node --test'
        }],
        message: 'Preview only. No project files have been changed.'
      }, origin);
    }

    if (req.url === '/api/approve') {
      const item = previews.get(body.previewId);

      if (!item || item.expires < Date.now()) {
        return send(res, 400, { error: 'Preview missing or expired. Create a new preview.' }, origin);
      }

      if (body.approved !== true) {
        return send(res, 400, { error: 'Explicit approval is required.' }, origin);
      }

      if (hash(fs.readFileSync(item.file, 'utf8')) !== item.originalHash) {
        previews.delete(body.previewId);
        return send(res, 409, { error: 'File changed since preview. Create a new preview.' }, origin);
      }

      const backup = item.file + '.devmate-backup';
      if (fs.existsSync(backup)) {
        return send(res, 409, { error: 'Existing backup found. Resolve it before applying another fix.' }, origin);
      }

      fs.writeFileSync(backup, item.original, { flag: 'wx' });

      const temp = item.file + '.devmate-temp';
      try {
        fs.writeFileSync(temp, item.proposed, { flag: 'wx' });
        JSON.parse(fs.readFileSync(temp, 'utf8'));
        fs.renameSync(temp, item.file);
      } catch (error) {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
        throw error;
      }

      const rollbackId = crypto.randomUUID();
      rollbacks.set(rollbackId, {
        file: item.file,
        backup,
        appliedHash: hash(item.proposed)
      });

      previews.delete(body.previewId);

      return send(res, 200, {
        success: true,
        rollbackId,
        updated: 'package.json',
        message: 'Approved fix applied and JSON verified. No commands were executed.'
      }, origin);
    }

    if (req.url === '/api/rollback') {
      const item = rollbacks.get(body.rollbackId);

      if (!item || body.approved !== true) {
        return send(res, 400, { error: 'Valid rollback ID and explicit approval required.' }, origin);
      }

      if (!fs.existsSync(item.backup) ||
          hash(fs.readFileSync(item.file, 'utf8')) !== item.appliedHash) {
        return send(res, 409, { error: 'File changed after the fix or backup is unavailable. Manual review required.' }, origin);
      }

      const oldContent = fs.readFileSync(item.backup, 'utf8');
      JSON.parse(oldContent);

      fs.writeFileSync(item.file + '.devmate-rollback-temp', oldContent, { flag: 'wx' });
      fs.renameSync(item.file + '.devmate-rollback-temp', item.file);
      fs.unlinkSync(item.backup);
      rollbacks.delete(body.rollbackId);

      return send(res, 200, {
        success: true,
        message: 'Rollback completed and original package.json restored.'
      }, origin);
    }

    return send(res, 404, { error: 'Route not found.' }, origin);
  } catch (error) {
    return send(res, 400, { error: error.message || 'Request failed.' }, origin);
  }
});

server.listen(PORT, HOST, () => {
  console.log('\nDevMate Local Agent v1.7.2');
  console.log(`Running: http://${HOST}:${PORT}`);
  console.log('\nNEW ACCESS TOKEN (keep private):');
  console.log(TOKEN);
  console.log('\nPress Ctrl+C to stop.\n');
});
