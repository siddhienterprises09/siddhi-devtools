
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const MAX_BODY = 100 * 1024;
const RATE_WINDOW = 60 * 1000;
const RATE_LIMIT = 30;

const rateLimits = new Map();

const patterns = [
  {
    id: 'npm-eresolve',
    title: 'npm dependency conflict detected',
    confidence: 'High',
    patterns: [/ERESOLVE/i, /unable to resolve dependency tree/i, /peer dep(endency)? conflict/i],
    cause: 'Two or more packages require incompatible dependency versions.',
    nextStep: 'Check the package versions mentioned in the error. Review peer dependency requirements before changing package versions.',
    suggestedCommand: 'npm ls',
    explanation: 'This command displays the installed dependency tree so you can identify conflicting packages.'
  },
  {
    id: 'missing-script',
    title: 'Requested npm script is missing',
    confidence: 'High',
    patterns: [/missing script/i, /Missing script:/i],
    cause: 'The requested script is not defined in package.json.',
    nextStep: 'Open package.json and check the scripts section. Add the required script with the correct command.',
    suggestedCommand: 'npm run',
    explanation: 'Lists the scripts currently available in package.json.'
  },
  {
    id: 'module-not-found',
    title: 'Module or package not found',
    confidence: 'High',
    patterns: [/MODULE_NOT_FOUND/i, /Cannot find module/i, /ERR_MODULE_NOT_FOUND/i, /Cannot resolve module/i],
    cause: 'The application cannot locate a required module or package.',
    nextStep: 'Check the package name, import path and whether the dependency is installed.',
    suggestedCommand: 'npm ls',
    explanation: 'Shows installed packages and can help identify a missing dependency.'
  },
  {
    id: 'enoent',
    title: 'Required file or directory not found',
    confidence: 'High',
    patterns: [/ENOENT/i, /no such file or directory/i],
    cause: 'A process tried to access a file or directory that does not exist at the specified path.',
    nextStep: 'Check the full path in the error. Confirm the file exists and verify the working directory.',
    suggestedCommand: 'dir',
    explanation: 'Lists files and folders in the current Windows directory.'
  },
  {
    id: 'permission',
    title: 'File or folder permission error',
    confidence: 'High',
    patterns: [/EACCES/i, /EPERM/i, /permission denied/i, /operation not permitted/i],
    cause: 'The current process does not have sufficient permission for the requested operation.',
    nextStep: 'Check file ownership, folder permissions and whether another process is using the file. Avoid changing system-wide permissions without understanding the impact.',
    suggestedCommand: 'npm cache verify',
    explanation: 'Verifies the npm cache; it does not change system permissions.'
  },
  {
    id: 'expo-version',
    title: 'Expo dependency or SDK compatibility issue',
    confidence: 'High',
    patterns: [/expo.*version/i, /SDK version mismatch/i, /incompatible with this version of Expo/i, /expo-doctor/i],
    cause: 'One or more Expo packages may not match the installed Expo SDK.',
    nextStep: 'Check the Expo SDK version and identify packages reported as incompatible. Review the recommended compatible versions before upgrading.',
    suggestedCommand: 'npx expo-doctor',
    explanation: 'Checks common Expo project configuration and dependency compatibility issues.'
  },
  {
    id: 'gradle',
    title: 'Android Gradle build failure',
    confidence: 'High',
    patterns: [/Gradle build failed/i, /BUILD FAILED/i, /Could not resolve all files/i, /Execution failed for task/i, /Could not resolve plugin/i],
    cause: 'The Android build process failed. Possible causes include incompatible Gradle or Android plugin versions, missing dependencies or configuration errors.',
    nextStep: 'Find the first specific error above BUILD FAILED. Check the failing task and the Gradle or Android plugin versions.',
    suggestedCommand: 'gradlew.bat tasks',
    explanation: 'Lists available Gradle tasks. Run it from the Android project directory.'
  },
  {
    id: 'typescript',
    title: 'TypeScript compilation error',
    confidence: 'High',
    patterns: [/TS\d{4}:/i, /Type .* is not assignable to type/i, /Property .* does not exist on type/i],
    cause: 'The TypeScript compiler found a type mismatch, missing property or invalid type declaration.',
    nextStep: 'Open the file and line number reported in the error. Compare the expected type with the actual value.',
    suggestedCommand: 'npx tsc --noEmit',
    explanation: 'Checks TypeScript types without generating output files.'
  },
  {
    id: 'git',
    title: 'Git operation failed',
    confidence: 'High',
    patterns: [/fatal: not a git repository/i, /rejected.*non-fast-forward/i, /CONFLICT \(content\)/i, /merge conflict/i, /not something we can merge/i],
    cause: 'Git could not complete the requested repository operation.',
    nextStep: 'Check the repository directory, current branch and conflict details before attempting another Git operation.',
    suggestedCommand: 'git status',
    explanation: 'Shows the current branch and repository changes.'
  },
  {
    id: 'network',
    title: 'Network or package registry connection error',
    confidence: 'High',
    patterns: [/ECONNRESET/i, /ETIMEDOUT/i, /ENOTFOUND/i, /ECONNREFUSED/i, /network request failed/i, /fetch failed/i],
    cause: 'The application or package manager could not establish a reliable network connection.',
    nextStep: 'Check internet connectivity, proxy settings and package registry availability. Retry after confirming the connection.',
    suggestedCommand: 'npm ping',
    explanation: 'Checks whether npm can communicate with its configured registry.'
  },
  {
    id: 'react',
    title: 'React application error',
    confidence: 'Medium',
    patterns: [/Invalid hook call/i, /Objects are not valid as a React child/i, /Too many re-renders/i, /Element type is invalid/i],
    cause: 'The React application encountered a component, rendering or Hooks usage problem.',
    nextStep: 'Inspect the component and stack trace. Check Hooks usage, component exports and the values being rendered.',
    suggestedCommand: 'npm run',
    explanation: 'Lists available project scripts so you can identify the correct development or test command.'
  },
  {
    id: 'node',
    title: 'Node.js runtime error',
    confidence: 'Medium',
    patterns: [/ReferenceError:/i, /SyntaxError:/i, /TypeError:/i, /RangeError:/i],
    cause: 'Node.js encountered a runtime or JavaScript execution error.',
    nextStep: 'Read the first error and stack trace. Inspect the referenced file and line before changing code.',
    suggestedCommand: 'node --check server.js',
    explanation: 'Checks server.js for JavaScript syntax errors. Replace the filename with the affected file when appropriate.'
  },
  {
    id: 'yaml',
    title: 'YAML or workflow configuration error',
    confidence: 'Medium',
    patterns: [/YAMLException/i, /bad indentation/i, /mapping values are not allowed/i, /Invalid workflow file/i],
    cause: 'A YAML configuration file may contain invalid indentation, syntax or structure.',
    nextStep: 'Check indentation and the line reported by the parser. YAML uses spaces, not tabs, for indentation.',
    suggestedCommand: 'git diff',
    explanation: 'Reviews your local changes so you can inspect the configuration edit.'
  }
];

function send(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(data));
}

function getClientKey(req) {
  return req.socket.remoteAddress || 'unknown';
}

function isRateLimited(req) {
  const key = getClientKey(req);
  const now = Date.now();
  let entry = rateLimits.get(key);

  if (!entry || now - entry.start > RATE_WINDOW) {
    entry = { start: now, count: 0 };
  }

  entry.count++;
  rateLimits.set(key, entry);

  return entry.count > RATE_LIMIT;
}

function extractDetails(log) {
  const packageMatch =
    log.match(/(?:npm (?:ERR!|error).*?)?([@a-z0-9._/-]+)@(\d+\.\d+\.\d+(?:-[\w.-]+)?)/i);

  const fileMatches = [
    ...log.matchAll(/((?:[A-Za-z]:\\|\/)[^\r\n"'<>]+?\.(?:js|jsx|ts|tsx|json|gradle|yml|yaml))/gi)
  ];

  const lineMatch = log.match(/(?:at .*?:|:)(\d+):(\d+)/);

  const errorLine = log
    .split(/\r?\n/)
    .find(line => /\b(error|err!|failed|failure|exception|fatal)\b/i.test(line));

  return {
    package: packageMatch ? packageMatch[1] : null,
    version: packageMatch ? packageMatch[2] : null,
    file: fileMatches.length ? fileMatches[0][1].trim() : null,
    line: lineMatch ? Number(lineMatch[1]) : null,
    column: lineMatch ? Number(lineMatch[2]) : null,
    errorLine: errorLine ? errorLine.trim().slice(0, 300) : null
  };
}

function diagnose(log, environment) {
  const matched = patterns.find(item =>
    item.patterns.some(pattern => pattern.test(log))
  );

  const details = extractDetails(log);

  if (matched) {
    return {
      success: true,
      id: matched.id,
      title: matched.title,
      cause: matched.cause,
      nextStep: matched.nextStep,
      suggestedCommand: matched.suggestedCommand,
      explanation: matched.explanation,
      confidence: matched.confidence,
      environment: environment || 'Auto Detect',
      details,
      disclaimer: 'Rule-based diagnosis based on the supplied log. This is not an AI-generated or guaranteed fix. DevMate has not changed your files or executed any commands. Review suggested commands before running them.'
    };
  }

  return {
    success: true,
    id: 'unknown',
    title: 'No exact error pattern identified',
    cause: 'DevMate could not match this log to a known error pattern. The available log may be incomplete or the error may require deeper investigation.',
    nextStep: 'Copy the complete error output, including the first error message and surrounding lines. Check the file and line number if shown.',
    suggestedCommand: 'git status',
    explanation: 'Shows your current repository state. It does not diagnose the unknown error by itself.',
    confidence: 'Low',
    environment: environment || 'Auto Detect',
    details,
    disclaimer: 'This is a partial rule-based diagnosis. No guaranteed fix is available. DevMate has not changed your files or executed any commands.'
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';

    req.on('data', chunk => {
      body += chunk.toString('utf8');

      if (Buffer.byteLength(body, 'utf8') > MAX_BODY) {
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
      }
    });

    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');

  if (req.method === 'GET' && pathname === '/api/health') {
    return send(res, 200, {
      status: 'ok',
      service: 'DevMate',
      version: '1.1.0',
      mode: 'rule-based'
    });
  }

  if (req.method === 'POST' && pathname === '/api/diagnose') {
    if (isRateLimited(req)) {
      return send(res, 429, {
        success: false,
        error: 'Too many requests. Please wait and try again.'
      });
    }

    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      return send(res, 415, {
        success: false,
        error: 'Content-Type must be application/json.'
      });
    }

    try {
      const raw = await readBody(req);
      const data = JSON.parse(raw);

      if (!data || typeof data.log !== 'string' || !data.log.trim()) {
        return send(res, 400, {
          success: false,
          error: 'Please provide an error log.'
        });
      }

      if (data.log.length > MAX_BODY) {
        return send(res, 413, {
          success: false,
          error: 'The error log is too large. Maximum size is 100 KB.'
        });
      }

      const environment =
        typeof data.environment === 'string'
          ? data.environment.slice(0, 80)
          : 'Auto Detect';

      return send(res, 200, diagnose(data.log, environment));
    } catch (error) {
      if (error.message === 'BODY_TOO_LARGE') return;

      return send(res, 400, {
        success: false,
        error: 'Invalid JSON request. Please check the submitted data.'
      });
    }
  }

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const filePath = path.join(__dirname, 'index.html');

    fs.readFile(filePath, (error, content) => {
      if (error) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('DevMate frontend could not be loaded.');
      }

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
      });

      res.end(content);
    });

    return;
  }

  send(res, 404, {
    success: false,
    error: 'Route not found.'
  });
});

server.listen(PORT, HOST, () => {
  console.log(`DevMate v1.1 server running on port ${PORT}`);
});
