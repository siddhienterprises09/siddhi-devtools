
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const VERSION = '1.3.0';
const MAX_BODY = 100 * 1024;
const RATE_LIMIT = 30;
const RATE_WINDOW = 60 * 1000;

const requests = new Map();

const rules = [
  {
    id: 'npm-dependency-conflict',
    title: 'npm dependency conflict detected',
    pattern: /ERESOLVE|unable to resolve dependency tree|Could not resolve dependency/i,
    cause: 'Two or more packages may require incompatible dependency versions.',
    nextStep: 'Review the package versions and peer dependency requirements in the npm error output.',
    command: 'npm ls',
    explanation: 'Checks the installed dependency tree and helps identify conflicting packages.',
    confidence: 'High'
  },
  {
    id: 'missing-script',
    title: 'Missing npm script detected',
    pattern: /Missing script:\s*['"]?([^'"\n]+)?|missing script/i,
    cause: 'The requested script may not be defined in package.json.',
    nextStep: 'Open package.json and check the scripts section.',
    command: 'npm run',
    explanation: 'Lists the scripts currently available in package.json.',
    confidence: 'High'
  },
  {
    id: 'module-not-found',
    title: 'Module not found',
    pattern: /Cannot find module|Module not found|ERR_MODULE_NOT_FOUND|Cannot resolve module/i,
    cause: 'A required module may be missing or its import path may be incorrect.',
    nextStep: 'Check the import path and confirm that the required package is installed.',
    command: 'npm ls',
    explanation: 'Lists installed packages so you can check whether the required dependency exists.',
    confidence: 'High'
  },
  {
    id: 'missing-file',
    title: 'File or directory not found',
    pattern: /ENOENT|no such file or directory|file not found/i,
    cause: 'The application is trying to access a file or directory that cannot be found.',
    nextStep: 'Check the file path, spelling, and whether the file exists.',
    command: 'dir',
    explanation: 'Lists files and folders in the current Windows directory.',
    confidence: 'High'
  },
  {
    id: 'permission-error',
    title: 'Permission error detected',
    pattern: /EACCES|EPERM|permission denied|access is denied/i,
    cause: 'The process may not have sufficient permission to access a file or directory.',
    nextStep: 'Review the file permissions and the account running the process.',
    command: 'npm config get cache',
    explanation: 'Displays the npm cache directory for further permission investigation.',
    confidence: 'High'
  },
  {
    id: 'expo-version',
    title: 'Expo compatibility issue',
    pattern: /Expo.*(version|incompatible)|incompatible.*Expo|React Native version mismatch|expo doctor/i,
    cause: 'Expo and one or more installed dependencies may have incompatible versions.',
    nextStep: 'Check the Expo SDK compatibility requirements for the installed packages.',
    command: 'npx expo-doctor',
    explanation: 'Checks common Expo project configuration and dependency compatibility issues.',
    confidence: 'High'
  },
  {
    id: 'gradle-build',
    title: 'Android Gradle build failure',
    pattern: /Gradle build failed|BUILD FAILED|Could not resolve all files for configuration|Execution failed for task|A problem occurred configuring project/i,
    cause: 'An Android build task, plugin, dependency, or project configuration may have failed.',
    nextStep: 'Review the first specific Gradle error and identify the failing task.',
    command: 'gradlew.bat assembleDebug',
    explanation: 'Runs the Android debug build from the android project directory.',
    confidence: 'High'
  },
  {
    id: 'git-error',
    title: 'Git error detected',
    pattern: /fatal:|error: failed to push|rejected.*non-fast-forward|not a git repository|CONFLICT \(content\)/i,
    cause: 'A Git repository, commit, merge, or remote operation may have failed.',
    nextStep: 'Review the Git error and check the repository status and remote configuration.',
    command: 'git status',
    explanation: 'Displays the current branch and working-tree status.',
    confidence: 'High'
  },
  {
    id: 'network-error',
    title: 'Network or registry error',
    pattern: /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|network error|fetch failed|unable to connect/i,
    cause: 'The process may be unable to reach a required server or package registry.',
    nextStep: 'Check network connectivity, registry availability, and proxy settings.',
    command: 'npm ping',
    explanation: 'Checks whether the configured npm registry responds.',
    confidence: 'High'
  },
  {
    id: 'typescript-error',
    title: 'TypeScript compilation error',
    pattern: /TS\d{3,5}:|Type .* is not assignable|Property .* does not exist on type|Cannot find name/i,
    cause: 'A TypeScript type, declaration, or compilation issue was detected.',
    nextStep: 'Review the TypeScript error location and correct the reported type or declaration.',
    command: 'npx tsc --noEmit',
    explanation: 'Checks TypeScript files without generating compiled output.',
    confidence: 'High'
  },
  {
    id: 'react-error',
    title: 'React application error',
    pattern: /Invalid hook call|Objects are not valid as a React child|Too many re-renders|Each child in a list should have a unique "key"|Element type is invalid/i,
    cause: 'A React component, rendering, or Hooks usage issue may be present.',
    nextStep: 'Review the component and stack trace around the reported error.',
    command: 'npm ls react react-dom',
    explanation: 'Checks the installed React and React DOM versions.',
    confidence: 'High'
  },
  {
    id: 'node-runtime',
    title: 'Node.js runtime error',
    pattern: /TypeError:|ReferenceError:|SyntaxError:|RangeError:|ERR_INVALID_ARG_TYPE/i,
    cause: 'The Node.js process encountered a runtime or JavaScript error.',
    nextStep: 'Review the error message and stack trace to identify the failing code.',
    command: 'node --version',
    explanation: 'Displays the installed Node.js version.',
    confidence: 'Medium'
  },
  {
    id: 'yaml-error',
    title: 'YAML or workflow configuration error',
    pattern: /YAMLException|yaml parse error|Invalid YAML|did not find expected key|mapping values are not allowed/i,
    cause: 'A YAML file may contain invalid indentation, syntax, or configuration.',
    nextStep: 'Review indentation, colons, list markers, and the line reported by the parser.',
    command: 'git diff --check',
    explanation: 'Checks changed files for whitespace errors.',
    confidence: 'High'
  }
];

function extractPackages(log) {
  const found = new Map();

  const patterns = [
    /\bFound:\s+(@?[\w.-]+(?:\/[\w.-]+)?)@([0-9][\w.+-]*)/gi,
    /\b(@[\w.-]+\/[\w.-]+|[\w.-]+)@([0-9]+\.[0-9]+(?:\.[0-9]+)?(?:[-+][\w.-]+)?)/g
  ];

  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(log)) !== null) {
      const name = match[1];
      const version = match[2];
      if (name && version && !found.has(name.toLowerCase())) {
        found.set(name.toLowerCase(), { name, version });
      }
    }
  }

  return Array.from(found.values()).slice(0, 20);
}

function extractFileLocation(log) {
  const patterns = [
    /Error in File\s+(.+?):(\d+):(\d+)/i,
    /\(([^()\n]+\.[a-z0-9]+):(\d+):(\d+)\)/i,
    /at\s+.+?\s+\(([^()\n]+\.[a-z0-9]+):(\d+):(\d+)\)/i,
    /((?:[A-Za-z]:\\|\.{0,2}\/)?[\w./\\ -]+\.[a-z0-9]+):(\d+):(\d+)/i,
    /((?:[A-Za-z]:\\|\.{0,2}\/)?[\w./\\ -]+\.[a-z0-9]+):(\d+)/i
  ];

  for (const regex of patterns) {
    const match = log.match(regex);
    if (match) {
      return {
        file: match[1].trim(),
        line: Number(match[2]),
        column: match[3] ? Number(match[3]) : null
      };
    }
  }

  return { file: null, line: null, column: null };
}

function extractRelevantErrors(log) {
  const lines = log.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

  const important = lines.filter(line =>
    /ERESOLVE|npm ERR!|Error:|TypeError:|ReferenceError:|SyntaxError:|fatal:|BUILD FAILED|Execution failed|Cannot find module|Module not found|ENOENT|EACCES|EPERM|TS\d{3,5}:|YAMLException|ECONNREFUSED|ETIMEDOUT/i.test(line)
  );

  const selected = (important.length ? important : lines).slice(0, 5);
  const errorLines = selected.map(line => line.slice(0, 500));

  return {
    errorLines,
    relevantError: errorLines[0] || null
  };
}

function diagnose(log, environment) {
  const matches = rules.filter(rule => rule.pattern.test(log));
  const primary = matches[0] || null;

  const packages = extractPackages(log);
  const location = extractFileLocation(log);
  const errors = extractRelevantErrors(log);

  const details = {
    package: packages[0]?.name || null,
    version: packages[0]?.version || null,
    packages,
    file: location.file,
    line: location.line,
    column: location.column,
    errorLine: errors.relevantError,
    relevantError: errors.relevantError,
    errorLines: errors.errorLines
  };

  if (!primary) {
    return {
      success: true,
      id: 'unknown-error',
      title: 'Error detected — more information required',
      cause: 'DevMate could not confidently match this log to a known diagnostic rule.',
      nextStep: 'Review the complete error message and stack trace. Check the first error rather than only the final failure message.',
      suggestedCommand: null,
      explanation: 'This is a general fallback diagnosis. No specific root cause has been confirmed.',
      confidence: 'Low',
      environment: environment || 'Auto Detect',
      details,
      matches: [],
      detectedErrors: [],
      disclaimer: 'Rule-based diagnostic suggestion only. It is not guaranteed to identify the root cause. DevMate has not changed files or executed commands.'
    };
  }

  return {
    success: true,
    id: primary.id,
    title: primary.title,
    cause: primary.cause,
    nextStep: primary.nextStep,
    suggestedCommand: primary.command,
    explanation: primary.explanation,
    confidence: matches.length > 1 ? 'High — multiple error patterns detected' : primary.confidence,
    environment: environment || 'Auto Detect',
    details,
    matches: matches.map(rule => ({
      id: rule.id,
      title: rule.title,
      cause: rule.cause,
      nextStep: rule.nextStep,
      suggestedCommand: rule.command,
      confidence: rule.confidence
    })),
    detectedErrors: matches.map(rule => rule.id),
    disclaimer: 'Rule-based diagnostic suggestion only. It is not guaranteed to identify the root cause. DevMate has not changed files or executed commands.'
  };
}

function send(res, status, data, contentType = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  });
  res.end(contentType.startsWith('application/json') ? JSON.stringify(data) : data);
}

function allowedRequest(req, res) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let entry = requests.get(ip);

  if (!entry || now - entry.start > RATE_WINDOW) {
    entry = { start: now, count: 0 };
  }

  entry.count += 1;
  requests.set(ip, entry);

  if (entry.count > RATE_LIMIT) {
    send(res, 429, { success: false, error: 'Too many requests. Please try again later.' });
    return false;
  }

  return true;
}

function readBody(req, res) {
  return new Promise((resolve, reject) => {
    let body = '';
    let rejected = false;

    req.on('data', chunk => {
      if (rejected) return;

      body += chunk.toString('utf8');

      if (Buffer.byteLength(body, 'utf8') > MAX_BODY) {
        rejected = true;
        send(res, 413, { success: false, error: 'Request body exceeds the 100KB limit.' });
        req.resume();
        reject(new Error('Body too large'));
      }
    });

    req.on('end', () => {
      if (!rejected) resolve(body);
    });

    req.on('error', error => {
      if (!rejected) reject(error);
    });
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/api/health') {
    return send(res, 200, {
      status: 'ok',
      service: 'DevMate',
      version: VERSION,
      mode: 'rule-based'
    });
  }

  if (req.method === 'POST' && req.url === '/api/diagnose') {
    if (!allowedRequest(req, res)) return;

    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      return send(res, 415, {
        success: false,
        error: 'Content-Type must be application/json.'
      });
    }

    try {
      const body = await readBody(req, res);
      if (res.writableEnded) return;

      if (!body.trim()) {
        return send(res, 400, { success: false, error: 'Request body is empty.' });
      }

      let data;
      try {
        data = JSON.parse(body);
      } catch {
        return send(res, 400, { success: false, error: 'Invalid JSON request.' });
      }

      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return send(res, 400, { success: false, error: 'JSON body must be an object.' });
      }

      if (typeof data.log !== 'string' || !data.log.trim()) {
        return send(res, 400, { success: false, error: 'A non-empty log string is required.' });
      }

      const result = diagnose(data.log, data.environment);
      return send(res, 200, result);
    } catch (error) {
      if (!res.writableEnded) {
        return send(res, 500, { success: false, error: 'Unable to process the diagnostic request.' });
      }
    }
  }

  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    const file = path.join(__dirname, 'index.html');

    return fs.readFile(file, 'utf8', (error, html) => {
      if (error) {
        return send(res, 500, 'DevMate dashboard could not be loaded.', 'text/plain; charset=utf-8');
      }
      send(res, 200, html, 'text/html; charset=utf-8');
    });
  }

  return send(res, 404, { success: false, error: 'Route not found.' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DevMate v${VERSION} server running on port ${PORT}`);
});
