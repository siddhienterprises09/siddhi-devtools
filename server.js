
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const MAX_BODY = 100 * 1024;
const requests = new Map();

const RULES = [
  {
    id: 'npm-dependency-conflict',
    pattern: /ERESOLVE|unable to resolve dependency tree|peer dep/i,
    title: 'npm dependency conflict detected',
    cause: 'Two or more packages require incompatible dependency versions.',
    nextStep: 'Review the package versions and peer dependency requirements shown in the error.',
    command: 'npm ls',
    explanation: 'npm found incompatible dependency requirements. Check the conflicting package and peer dependency versions before changing packages.'
  },
  {
    id: 'missing-script',
    pattern: /Missing script:\s*['"]?([^'"\r\n]+)/i,
    title: 'Missing npm script',
    cause: 'The requested script is not defined in package.json.',
    nextStep: 'Open package.json and check the scripts section.',
    command: 'npm run',
    explanation: 'The requested script name was not found in the package scripts configuration.'
  },
  {
    id: 'module-not-found',
    pattern: /Cannot find module|Module not found|ERR_MODULE_NOT_FOUND|Failed to resolve import/i,
    title: 'Module not found',
    cause: 'A required module or import could not be resolved.',
    nextStep: 'Check the import path and confirm the required package is installed.',
    command: 'npm ls',
    explanation: 'The application cannot resolve a referenced module. Verify its name, installation and import path.'
  },
  {
    id: 'missing-file',
    pattern: /ENOENT|no such file or directory|Could not find file/i,
    title: 'Missing file or directory',
    cause: 'A required file or directory could not be found.',
    nextStep: 'Check the file path, filename and working directory.',
    command: 'dir',
    explanation: 'The process tried to access a file or directory that does not exist at the specified location.'
  },
  {
    id: 'permission-error',
    pattern: /EACCES|EPERM|permission denied|Access is denied/i,
    title: 'Permission error',
    cause: 'The process does not have sufficient access to a resource.',
    nextStep: 'Review file permissions and the account running the process.',
    command: 'npm config get prefix',
    explanation: 'The operating system denied access to a file, folder or process operation.'
  },
  {
    id: 'expo-version',
    pattern: /Expo.*(version|SDK)|incompatible.*expo|React Native version mismatch/i,
    title: 'Expo or React Native version mismatch',
    cause: 'Installed Expo and React Native versions may be incompatible.',
    nextStep: 'Review the Expo SDK compatibility requirements.',
    command: 'npx expo-doctor',
    explanation: 'The project may contain package versions that do not match its Expo SDK.'
  },
  {
    id: 'gradle-build',
    pattern: /Gradle build failed|Execution failed for task|Could not resolve all files|A problem occurred configuring project/i,
    title: 'Android Gradle build failure',
    cause: 'The Android build encountered a Gradle configuration or dependency error.',
    nextStep: 'Inspect the first underlying Gradle error and verify Android build configuration.',
    command: 'gradlew build',
    explanation: 'The Gradle build system could not complete a build task.'
  },
  {
    id: 'git-error',
    pattern: /fatal:|git error|failed to push|rejected.*non-fast-forward|not a git repository/i,
    title: 'Git operation failed',
    cause: 'A Git command or repository operation failed.',
    nextStep: 'Review the repository state, branch and remote configuration.',
    command: 'git status',
    explanation: 'The Git operation could not complete. The exact message should identify the repository or synchronization issue.'
  },
  {
    id: 'network-error',
    pattern: /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|network error|fetch failed|ECONNRESET/i,
    title: 'Network or registry error',
    cause: 'A network connection or remote service request failed.',
    nextStep: 'Check network connectivity, registry availability and proxy settings.',
    command: 'npm ping',
    explanation: 'The application could not successfully communicate with a remote service.'
  },
  {
    id: 'typescript-error',
    pattern: /TS\d{4}:|TypeScript.*error|type .* is not assignable/i,
    title: 'TypeScript compilation error',
    cause: 'The code contains a TypeScript type or compilation issue.',
    nextStep: 'Inspect the reported file and line, then correct the type mismatch.',
    command: 'npx tsc --noEmit',
    explanation: 'TypeScript reported a compilation or type-checking problem.'
  },
  {
    id: 'react-error',
    pattern: /Invalid hook call|Objects are not valid as a React child|Too many re-renders|Each child in a list should have a unique|Minified React error/i,
    title: 'React application error',
    cause: 'A React component, rendering or Hooks issue was detected.',
    nextStep: 'Inspect the component and verify Hooks and rendering rules.',
    command: 'npm ls react react-dom',
    explanation: 'The error matches a common React rendering or component usage problem.'
  },
  {
    id: 'yaml-error',
    pattern: /YAMLException|YAML parse error|mapping values are not allowed|did not find expected key/i,
    title: 'YAML configuration error',
    cause: 'A YAML file may contain invalid syntax or indentation.',
    nextStep: 'Review indentation, colons and configuration structure.',
    command: 'git diff',
    explanation: 'The configuration parser could not interpret the YAML document.'
  },
  {
    id: 'node-runtime',
    pattern: /ReferenceError:|TypeError:|SyntaxError:|RangeError:/,
    title: 'Node.js runtime error',
    cause: 'The application encountered a JavaScript runtime error.',
    nextStep: 'Inspect the stack trace and locate the first relevant application file.',
    command: 'node --trace-uncaught server.js',
    explanation: 'A JavaScript runtime exception interrupted application execution.'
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
        reject(new Error('Request body exceeds 100KB limit.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function extractDetails(log) {
  const packageMatches = [
    ...log.matchAll(/(?:Found:|peer\s+\w+|from)\s+(@?[\w./-]+)@(\d+(?:\.\d+)*(?:[-+][\w.-]+)?)/gi)
  ];

  const packages = [...new Map(
    packageMatches.map(m => [m[1] + '@' + m[2], {
      name: m[1],
      version: m[2]
    }])
  ).values()];

  const location = log.match(
    /(?:at\s+)?((?:[A-Za-z]:)?[./\\\w @()-]+\.(?:js|jsx|ts|tsx|json|java|kt|gradle|yml|yaml)):(\d+):(\d+)/i
  );

  const numberedLine = log.match(/(?:line|Line)\s+(\d+)(?:[:,]\s*(?:column|Column)\s+(\d+))?/);

  const errorLines = log.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /error|failed|exception|cannot find|unable to|not found|ERESOLVE|fatal:/i.test(line))
    .slice(0, 12);

  const relevantError = errorLines
    .filter(line => line.length > 10)
    .sort((a, b) => b.length - a.length)[0] || log.split(/\r?\n/).find(Boolean) || '';

  return {
    packages,
    package: packages[0]?.name || null,
    version: packages[0]?.version || null,
    file: location?.[1] || null,
    line: location ? Number(location[2]) : numberedLine ? Number(numberedLine[1]) : null,
    column: location ? Number(location[3]) : numberedLine?.[2] ? Number(numberedLine[2]) : null,
    errorLine: relevantError.slice(0, 1000),
    relevantError: relevantError.slice(0, 2000),
    errorLines
  };
}

function diagnose(log, environment) {
  const details = extractDetails(log);
  const matches = RULES.filter(rule => rule.pattern.test(log));

  const detectedErrors = matches.map(rule => ({
    id: rule.id,
    title: rule.title,
    cause: rule.cause,
    nextStep: rule.nextStep,
    suggestedCommand: rule.command
  }));

  const primary = matches[0];

  if (!primary) {
    return {
      success: true,
      id: 'unknown-error',
      title: 'Error pattern not recognized',
      cause: 'DevMate could not confidently match this log to a known diagnostic rule.',
      nextStep: 'Review the complete error message and stack trace. Identify the first actual error rather than the final failure summary.',
      suggestedCommand: 'npm run',
      explanation: 'No matching rule was found. This result is not an AI-generated diagnosis.',
      confidence: 'Low',
      environment,
      details,
      relevantError: details.relevantError,
      errorLines: details.errorLines,
      matches: [],
      detectedErrors: [],
      disclaimer: 'Rule-based suggestion only. Not guaranteed. DevMate has not changed files or executed commands.'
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
    confidence: matches.length > 1 ? 'Medium' : 'High',
    environment,
    details,
    relevantError: details.relevantError,
    errorLines: details.errorLines,
    matches: detectedErrors,
    detectedErrors,
    disclaimer: 'Rule-based suggestion only. Not guaranteed. DevMate has not changed files or executed commands.'
  };
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'GET' && pathname === '/api/health') {
    return send(res, 200, {
      status: 'ok',
      service: 'DevMate',
      version: '1.4.0',
      mode: 'rule-based'
    });
  }

  if (req.method === 'POST' && pathname === '/api/diagnose') {
    if (rateLimited(req.socket.remoteAddress || 'unknown')) {
      return send(res, 429, { success: false, error: 'Too many requests. Try again later.' });
    }

    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      return send(res, 415, { success: false, error: 'Content-Type must be application/json.' });
    }

    try {
      const raw = await readBody(req);
      const input = JSON.parse(raw);

      if (!input || typeof input.log !== 'string' || !input.log.trim()) {
        return send(res, 400, { success: false, error: 'A non-empty log string is required.' });
      }

      return send(res, 200, diagnose(input.log.slice(0, MAX_BODY), String(input.environment || 'Auto Detect')));
    } catch (error) {
      return send(res, 400, { success: false, error: error.message || 'Invalid request.' });
    }
  }

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const file = path.join(ROOT, 'index.html');
    if (!fs.existsSync(file)) return send(res, 404, { success: false, error: 'Dashboard not found.' });
    return send(res, 200, fs.readFileSync(file, 'utf8'), 'text/html; charset=utf-8');
  }

  return send(res, 404, { success: false, error: 'Route not found.' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DevMate v1.4.0 server running on port ${PORT}`);
});
