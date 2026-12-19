
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const MAX_BODY = 8 * 1024 * 1024;
const MAX_ZIP = 5 * 1024 * 1024;
const MAX_FILES = 1500;
const MAX_UNCOMPRESSED = 30 * 1024 * 1024;
const requests = new Map();

const RULES = [
  {
    id: 'npm-dependency-conflict',
    pattern: /ERESOLVE|unable to resolve dependency tree|peer dep/i,
    title: 'npm dependency conflict detected',
    cause: 'Two or more packages require incompatible dependency versions.',
    nextStep: 'Review package versions and peer dependency requirements.',
    command: 'npm ls',
    explanation: 'npm found incompatible dependency requirements.'
  },
  {
    id: 'missing-script',
    pattern: /Missing script:/i,
    title: 'Missing npm script',
    cause: 'The requested script is not defined in package.json.',
    nextStep: 'Check the scripts section in package.json.',
    command: 'npm run',
    explanation: 'The requested script was not found.'
  },
  {
    id: 'module-not-found',
    pattern: /Cannot find module|Module not found|ERR_MODULE_NOT_FOUND/i,
    title: 'Module not found',
    cause: 'A required module could not be resolved.',
    nextStep: 'Check the import path and package installation.',
    command: 'npm ls',
    explanation: 'The application cannot resolve a referenced module.'
  },
  {
    id: 'gradle-build',
    pattern: /Gradle build failed|Execution failed for task|Could not resolve all files/i,
    title: 'Android Gradle build failure',
    cause: 'The Android build encountered a Gradle configuration or dependency error.',
    nextStep: 'Inspect the first underlying Gradle error.',
    command: 'gradlew build',
    explanation: 'Gradle could not complete a build task.'
  },
  {
    id: 'typescript-error',
    pattern: /TS\d{4}:|TypeScript.*error/i,
    title: 'TypeScript compilation error',
    cause: 'A TypeScript compilation or type-checking problem was detected.',
    nextStep: 'Inspect the reported file and line.',
    command: 'npx tsc --noEmit',
    explanation: 'TypeScript reported a compilation problem.'
  },
  {
    id: 'git-error',
    pattern: /fatal:|failed to push|not a git repository/i,
    title: 'Git operation failed',
    cause: 'A Git repository operation failed.',
    nextStep: 'Review repository state and remote configuration.',
    command: 'git status',
    explanation: 'The Git operation could not complete.'
  }
];

function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

function rateLimited(ip) {
  const now = Date.now();
  const entry = requests.get(ip) || { count: 0, start: now };

  if (now - entry.start > 60000) {
    entry.count = 0;
    entry.start = now;
  }

  entry.count++;
  requests.set(ip, entry);
  return entry.count > 30;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';

    req.on('data', chunk => {
      body += chunk;

      if (Buffer.byteLength(body) > MAX_BODY) {
        reject(new Error('Request body exceeds size limit.'));
        req.destroy();
      }
    });

    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function diagnose(log, environment) {
  const matches = RULES.filter(rule => rule.pattern.test(log));
  const primary = matches[0];

  const packages = [
    ...log.matchAll(/(?:Found:|peer\s+\w+|from)\s+(@?[\w./-]+)@(\d+(?:\.\d+)*)/gi)
  ].map(m => ({ name: m[1], version: m[2] }));

  const location = log.match(
    /((?:[A-Za-z]:)?[./\\\w @()-]+\.(?:js|jsx|ts|tsx|json)):(\d+):(\d+)/i
  );

  const relevant = log.split(/\r?\n/)
    .map(x => x.trim())
    .filter(x => /error|failed|exception|ERESOLVE|fatal:/i.test(x));

  const details = {
    packages,
    package: packages[0]?.name || null,
    version: packages[0]?.version || null,
    file: location?.[1] || null,
    line: location ? Number(location[2]) : null,
    column: location ? Number(location[3]) : null,
    errorLine: relevant[0] || ''
  };

  return {
    success: true,
    id: primary?.id || 'unknown-error',
    title: primary?.title || 'Error pattern not recognized',
    cause: primary?.cause || 'No known diagnostic rule matched this error.',
    nextStep: primary?.nextStep || 'Review the complete error log.',
    suggestedCommand: primary?.command || 'npm run',
    explanation: primary?.explanation || 'Rule-based analysis could not identify a known error.',
    confidence: primary ? 'High' : 'Low',
    environment,
    details,
    relevantError: relevant.slice(0, 10).join('\n'),
    errorLines: relevant.slice(0, 10),
    detectedErrors: matches.map(m => ({
      id: m.id,
      title: m.title,
      cause: m.cause,
      nextStep: m.nextStep,
      suggestedCommand: m.command
    })),
    disclaimer: 'Rule-based suggestion only. Not guaranteed. DevMate has not changed files or executed commands.'
  };
}

function scanProject(base64, filename) {
  if (typeof base64 !== 'string' || !base64 || base64.length > Math.ceil(MAX_ZIP * 4 / 3) + 100) {
    throw new Error('Invalid ZIP data or ZIP exceeds 5 MB.');
  }

  const zipBuffer = Buffer.from(base64, 'base64');

  if (zipBuffer.length > MAX_ZIP) {
    throw new Error('ZIP file exceeds 5 MB.');
  }

  if (zipBuffer.length < 4 ||
      zipBuffer[0] !== 0x50 ||
      zipBuffer[1] !== 0x4b) {
    throw new Error('Uploaded file is not a valid ZIP archive.');
  }

  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();

  if (entries.length > MAX_FILES) {
    throw new Error('Project contains too many files. Maximum: 1500.');
  }

  let totalSize = 0;
  const fileNames = [];

  for (const entry of entries) {
    if (entry.isDirectory) continue;

    const name = entry.entryName.replace(/\\/g, '/');

    if (name.startsWith('/') ||
        name.split('/').includes('..') ||
        /^[a-zA-Z]:/.test(name)) {
      throw new Error('Unsafe file path detected in ZIP.');
    }

    totalSize += Number(entry.header.size || 0);

    if (totalSize > MAX_UNCOMPRESSED) {
      throw new Error('Uncompressed project exceeds 30 MB.');
    }

    fileNames.push(name);
  }

  const findFile = (name) => {
    const entry = entries.find(e =>
      !e.isDirectory &&
      e.entryName.replace(/\\/g, '/').split('/').pop() === name
    );

    if (!entry) return null;

    if (entry.header.size > 1024 * 1024) {
      throw new Error(name + ' exceeds the 1 MB analysis limit.');
    }

    return entry.getData().toString('utf8');
  };

  const packageText = findFile('package.json');
  let pkg = null;

  if (packageText) {
    try {
      pkg = JSON.parse(packageText);
    } catch {
      throw new Error('package.json contains invalid JSON.');
    }
  }

  const dependencies = {
    ...(pkg?.dependencies || {}),
    ...(pkg?.devDependencies || {})
  };

  const dependencyNames = Object.keys(dependencies);

  const scripts = pkg?.scripts || {};
  const framework = dependencies.expo
    ? 'Expo / React Native'
    : dependencies.react
      ? 'React'
      : dependencies.next
        ? 'Next.js'
        : 'Node.js / npm';

  const findings = [];

  if (!pkg) {
    findings.push({
      severity: 'warning',
      title: 'package.json not found',
      description: 'No package.json was found in the uploaded project.'
    });
  } else {
    if (!pkg.name) {
      findings.push({
        severity: 'warning',
        title: 'Project name missing',
        description: 'package.json does not contain a project name.'
      });
    }

    if (!scripts.start && !scripts.dev) {
      findings.push({
        severity: 'warning',
        title: 'Start script missing',
        description: 'No start or dev script was found in package.json.'
      });
    }

    if (!scripts.test) {
      findings.push({
        severity: 'info',
        title: 'Test script not configured',
        description: 'No test script was found in package.json.'
      });
    }

    if (dependencies.react && dependencies['react-dom']) {
      if (dependencies.react !== dependencies['react-dom']) {
        findings.push({
          severity: 'warning',
          title: 'React version declarations differ',
          description: 'React and React DOM declare different version ranges. Verify compatibility.'
        });
      }
    }

    if (dependencies.expo && !dependencies.react) {
      findings.push({
        severity: 'warning',
        title: 'React dependency not declared',
        description: 'Expo project does not directly declare React.'
      });
    }

    if (dependencyNames.length === 0) {
      findings.push({
        severity: 'info',
        title: 'No dependencies declared',
        description: 'No dependencies were found in package.json.'
      });
    }
  }

  const lockFiles = fileNames.filter(name =>
    /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(name)
  );

  const importantFiles = fileNames.filter(name =>
    /(^|\/)(package\.json|app\.json|app\.config\.js|app\.config\.ts|tsconfig\.json|vite\.config\.[jt]s|next\.config\.[jt]s|Dockerfile|README\.md)$/.test(name)
  );

  return {
    success: true,
    project: {
      filename: String(filename || 'project.zip').slice(0, 150),
      name: pkg?.name || 'Unknown project',
      version: pkg?.version || 'Not specified',
      framework,
      totalFiles: fileNames.length,
      totalDependencies: dependencyNames.length,
      scripts: Object.keys(scripts),
      dependencies: dependencyNames.slice(0, 100),
      lockFiles,
      importantFiles: importantFiles.slice(0, 100)
    },
    findings,
    health: findings.some(f => f.severity === 'warning') ? 'Review required' : 'No basic issues detected',
    disclaimer: 'Automated static project inspection only. No project code was executed, installed or modified. Findings are not a guarantee of build success.'
  };
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'GET' && pathname === '/api/health') {
    return send(res, 200, {
      status: 'ok',
      service: 'DevMate',
      version: '1.5.0',
      mode: 'rule-based'
    });
  }

  if (req.method === 'POST' &&
      (pathname === '/api/diagnose' || pathname === '/api/scan')) {
    if (rateLimited(req.socket.remoteAddress || 'unknown')) {
      return send(res, 429, { success: false, error: 'Too many requests. Try again later.' });
    }

    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      return send(res, 415, { success: false, error: 'Content-Type must be application/json.' });
    }

    try {
      const raw = await readBody(req);
      const input = JSON.parse(raw);

      if (pathname === '/api/diagnose') {
        if (typeof input.log !== 'string' || !input.log.trim()) {
          return send(res, 400, { success: false, error: 'A non-empty log string is required.' });
        }

        return send(res, 200, diagnose(
          input.log.slice(0, 100 * 1024),
          String(input.environment || 'Auto Detect')
        ));
      }

      if (!input.zip) {
        return send(res, 400, { success: false, error: 'ZIP data is required.' });
      }

      return send(res, 200, scanProject(input.zip, input.filename));
    } catch (error) {
      return send(res, 400, {
        success: false,
        error: error.message || 'Invalid request.'
      });
    }
  }

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const file = path.join(ROOT, 'index.html');

    if (!fs.existsSync(file)) {
      return send(res, 404, { success: false, error: 'Dashboard not found.' });
    }

    return send(res, 200, fs.readFileSync(file, 'utf8'), 'text/html; charset=utf-8');
  }

  return send(res, 404, { success: false, error: 'Route not found.' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DevMate v1.5.0 server running on port ${PORT}`);
});
