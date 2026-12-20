
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const VERSION = '1.8.0';

const MAX_BODY = 8 * 1024 * 1024;
const MAX_ZIP = 5 * 1024 * 1024;
const MAX_FILES = 1500;
const MAX_UNCOMPRESSED = 30 * 1024 * 1024;
const MAX_FILE_SIZE = 1024 * 1024;

const RATE_LIMIT = 30;
const RATE_WINDOW = 60 * 1000;
const requests = new Map();

const RULES = [
  {
    id: 'npm_dependency_conflict',
    title: 'npm Dependency Conflict',
    pattern: /ERESOLVE|unable to resolve dependency tree|peer dep(endency)? conflict/i,
    cause: 'One or more packages require incompatible dependency versions.',
    nextStep: 'Inspect the conflicting package versions and peer dependency requirements before changing versions.',
    command: 'npm ls',
    confidence: 'High',
    risk: 'high'
  },
  {
    id: 'missing_npm_script',
    title: 'Missing npm Script',
    pattern: /Missing script:\s*['"]?([^'"\r\n]+)|npm ERR! Missing script/i,
    cause: 'The requested script is not defined in package.json.',
    nextStep: 'Check package.json and define the script using the correct command for your project.',
    command: 'npm run',
    confidence: 'High',
    risk: 'low'
  },
  {
    id: 'module_not_found',
    title: 'Module Not Found',
    pattern: /Cannot find module\s+['"]([^'"]+)['"]|Module not found:\s*Error:\s*Can't resolve\s+['"]([^'"]+)['"]/i,
    cause: 'A required module or package could not be resolved.',
    nextStep: 'Check whether this is a local import or an external package. Verify the path or dependency.',
    command: 'npm ls',
    confidence: 'High',
    risk: 'medium'
  },
  {
    id: 'enoent',
    title: 'Missing File or Directory',
    pattern: /ENOENT:\s*no such file or directory/i,
    cause: 'The application or build process could not find a required file or directory.',
    nextStep: 'Check the referenced path, filename spelling and whether the file exists.',
    command: 'dir',
    confidence: 'Medium',
    risk: 'medium'
  },
  {
    id: 'permission_error',
    title: 'Permission Error',
    pattern: /EACCES|EPERM|permission denied/i,
    cause: 'The process does not have the required file or directory permissions.',
    nextStep: 'Check file permissions and the account running the process.',
    command: 'npm config get cache',
    confidence: 'Medium',
    risk: 'medium'
  },
  {
    id: 'expo_mismatch',
    title: 'Expo Dependency Mismatch',
    pattern: /Expo SDK|expo install|expected version.*react native|react-native.*expected version/i,
    cause: 'Expo and one or more related package versions may be incompatible.',
    nextStep: 'Check the Expo SDK compatibility table and installed package versions before updating.',
    command: 'npx expo-doctor',
    confidence: 'Medium',
    risk: 'high'
  },
  {
    id: 'gradle_build',
    title: 'Android Gradle Build Error',
    pattern: /Gradle build failed|Could not resolve all files|Execution failed for task|BUILD FAILED/i,
    cause: 'The Android build encountered a Gradle task or dependency resolution error.',
    nextStep: 'Inspect the first underlying Gradle error and verify Android Gradle Plugin, Gradle and JDK compatibility.',
    command: 'gradlew tasks',
    confidence: 'Medium',
    risk: 'high'
  },
  {
    id: 'git_error',
    title: 'Git Error',
    pattern: /fatal:\s|error:\s*failed to push|rejected.*non-fast-forward|not a git repository/i,
    cause: 'Git could not complete the requested repository operation.',
    nextStep: 'Check repository status, branch and remote configuration before retrying.',
    command: 'git status',
    confidence: 'Medium',
    risk: 'medium'
  },
  {
    id: 'typescript_error',
    title: 'TypeScript Error',
    pattern: /error TS\d{3,5}|Type .* is not assignable to type|Property .* does not exist on type/i,
    cause: 'A TypeScript type or compilation error was detected.',
    nextStep: 'Inspect the reported file and line. Correct the type mismatch without suppressing type checking blindly.',
    command: 'npx tsc --noEmit',
    confidence: 'High',
    risk: 'medium'
  },
  {
    id: 'network_error',
    title: 'Network or Registry Error',
    pattern: /ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|network request failed/i,
    cause: 'A network connection or remote service request failed.',
    nextStep: 'Check network connectivity, registry availability and proxy settings.',
    command: 'npm ping',
    confidence: 'Medium',
    risk: 'low'
  },
  {
    id: 'node_runtime',
    title: 'Node.js Runtime Error',
    pattern: /SyntaxError:|ReferenceError:|TypeError:|RangeError:/i,
    cause: 'A JavaScript runtime error occurred.',
    nextStep: 'Inspect the stack trace and identify the first application file responsible.',
    command: 'node --version',
    confidence: 'Medium',
    risk: 'medium'
  },
  {
    id: 'yaml_error',
    title: 'YAML or Workflow Configuration Error',
    pattern: /YAMLException|Invalid workflow file|mapping values are not allowed|bad indentation/i,
    cause: 'A YAML or workflow configuration file may contain invalid syntax.',
    nextStep: 'Check indentation, colons, list formatting and workflow structure.',
    command: 'git diff',
    confidence: 'Medium',
    risk: 'medium'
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

function rateLimit(req, res) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let record = requests.get(ip);

  if (!record || now - record.start > RATE_WINDOW) {
    record = { start: now, count: 0 };
  }

  record.count++;
  requests.set(ip, record);

  if (record.count > RATE_LIMIT) {
    send(res, 429, {
      success: false,
      error: 'Rate limit exceeded. Please try again later.'
    });
    return false;
  }

  return true;
}

function readBody(req, res) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    let rejected = false;

    req.on('data', chunk => {
      size += chunk.length;

      if (size > MAX_BODY) {
        rejected = true;
        send(res, 413, {
          success: false,
          error: 'Request body exceeds the allowed size.'
        });
        reject(new Error('Request body too large'));
        req.pause();
        return;
      }

      body += chunk.toString('utf8');
    });

    req.on('end', () => {
      if (!rejected) resolve(body);
    });

    req.on('error', err => {
      if (!rejected) reject(err);
    });
  });
}

function getLineInfo(log) {
  const patterns = [
    /(?:at\s+)?([A-Za-z0-9_./\\-]+\.(?:js|jsx|ts|tsx|json|gradle|java)):(\d+):(\d+)/i,
    /([A-Za-z0-9_./\\-]+\.(?:js|jsx|ts|tsx|json|gradle|java)):(\d+)/i
  ];

  for (const pattern of patterns) {
    const match = log.match(pattern);

    if (match) {
      return {
        file: match[1],
        line: Number(match[2]),
        column: match[3] ? Number(match[3]) : null
      };
    }
  }

  return { file: null, line: null, column: null };
}

function buildDiagnosticRecommendations(rule, lineInfo) {
  if (!rule) return [];

  const affectedFile = lineInfo.file || null;
  const affectedLine = lineInfo.line || null;

  return [{
    id: 'rec_' + rule.id,
    findingId: rule.id,
    title: rule.title,
    description: rule.nextStep,
    recommendation: rule.nextStep,
    affectedFile,
    affectedLine,
    risk: rule.risk,
    actionType: 'manual',
    before: 'Current project configuration requires inspection.',
    after: 'Apply a verified change only after reviewing the actual project configuration.',
    requiresApproval: true,
    automaticallyApplicable: false,
    steps: [
      'Inspect the original error and affected file.',
      'Verify the relevant package or configuration requirements.',
      'Review the proposed change before applying it.',
      'Run the appropriate build or test after the change.'
    ]
  }];
}

function diagnose(log, environment) {
  const matches = [];

  for (const rule of RULES) {
    const match = log.match(rule.pattern);

    if (match) {
      matches.push({
        id: rule.id,
        title: rule.title,
        cause: rule.cause,
        nextStep: rule.nextStep,
        suggestedCommand: rule.command,
        confidence: rule.confidence,
        risk: rule.risk
      });
    }
  }

  const lineInfo = getLineInfo(log);
  const primary = matches[0] || null;
  const recommendations = buildDiagnosticRecommendations(
    primary ? RULES.find(r => r.id === primary.id) : null,
    lineInfo
  );

  const relevantLines = log
    .split(/\r?\n/)
    .filter(line => /error|failed|cannot|missing|exception|warning|resolve/i.test(line))
    .slice(0, 12);

  return {
    success: true,
    version: VERSION,
    environment: environment || 'Auto Detect',
    detected: Boolean(primary),
    title: primary ? primary.title : 'No Known Error Pattern Detected',
    cause: primary
      ? primary.cause
      : 'The supplied log did not match a currently supported diagnostic pattern.',
    nextStep: primary
      ? primary.nextStep
      : 'Review the complete error message and provide the relevant build or runtime log.',
    suggestedCommand: primary ? primary.suggestedCommand : null,
    confidence: primary ? primary.confidence : 'Low',
    risk: primary ? primary.risk : 'unknown',
    file: lineInfo.file,
    line: lineInfo.line,
    column: lineInfo.column,
    matches,
    recommendations,
    details: {
      relevantLines,
      logLength: log.length,
      staticAnalysis: true
    },
    disclaimer: 'DevMate uses rule-based log analysis. Suggestions are not proof that a fix will work. Review changes and verify them in your own environment.'
  };
}

function safeObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}

function getDependencies(pkg) {
  return {
    ...safeObject(pkg.dependencies),
    ...safeObject(pkg.devDependencies),
    ...safeObject(pkg.peerDependencies)
  };
}

function findPackageFile(files) {
  const exact = files.find(f => f === 'package.json');
  if (exact) return exact;

  return files.find(f => f.endsWith('/package.json')) || null;
}

function makeFinding(id, title, description, severity, file) {
  return {
    id,
    title,
    description,
    severity,
    file: file || 'package.json'
  };
}

function buildProjectRecommendations(findings, pkg, files) {
  const recommendations = [];
  const scripts = safeObject(pkg.scripts);
  const dependencies = getDependencies(pkg);
  const packageFile = findPackageFile(files) || 'package.json';

  for (const finding of findings) {
    let risk = 'medium';
    let before = 'Current configuration requires inspection.';
    let after = 'Review and apply a suitable change manually.';
    let steps = [];

    switch (finding.id) {
      case 'missing_package_json':
        risk = 'high';
        before = 'package.json is missing.';
        after = 'Create a valid package.json using the actual project structure.';
        steps = [
          'Identify the project framework and entry point.',
          'Create the package manifest with verified dependencies.',
          'Review scripts before installing packages.'
        ];
        break;

      case 'missing_name':
        risk = 'low';
        before = '"name" field is missing.';
        after = '"name": "your-project-name"';
        steps = [
          'Choose a valid lowercase project name.',
          'Add the name field to package.json.',
          'Validate the JSON file.'
        ];
        break;

      case 'missing_start_script':
        risk = 'medium';
        before = '"start" script is missing.';
        after = 'Add a start script matching the actual application entry point.';
        steps = [
          'Identify the correct application entry point.',
          'Determine the framework-specific start command.',
          'Add and verify the script locally.'
        ];
        break;

      case 'missing_dev_script':
        risk = 'medium';
        before = '"dev" script is missing.';
        after = 'Add a development script appropriate for the detected framework.';
        steps = [
          'Confirm the framework and development server.',
          'Choose its correct development command.',
          'Add and verify the script.'
        ];
        break;

      case 'missing_test_script':
        risk = 'medium';
        before = '"test" script is missing.';
        after = 'Configure a test script only after selecting a test runner.';
        steps = [
          'Identify the test framework, if any.',
          'Confirm its test command.',
          'Add the script and run the tests.'
        ];
        break;

      case 'react_version_mismatch':
        risk = 'high';
        before = 'React and React DOM version ranges differ.';
        after = 'Use compatible React and React DOM versions supported by the framework.';
        steps = [
          'Inspect the framework version.',
          'Check React and React DOM peer requirements.',
          'Choose compatible versions before changing dependencies.'
        ];
        break;

      case 'expo_missing_react':
        risk = 'high';
        before = 'Expo is declared without a React dependency.';
        after = 'Verify the Expo SDK requirements and add its compatible React dependency.';
        steps = [
          'Identify the installed Expo SDK.',
          'Check its supported React version.',
          'Review the dependency change before installing.'
        ];
        break;

      case 'next_missing_react':
        risk = 'high';
        before = 'Next.js is declared without React.';
        after = 'Verify and declare compatible React dependencies required by the Next.js version.';
        steps = [
          'Check the Next.js version.',
          'Inspect its React peer requirements.',
          'Review compatible dependency versions.'
        ];
        break;

      case 'no_dependencies':
        risk = 'medium';
        before = 'No dependencies are declared.';
        after = 'Declare only the packages required by the actual project.';
        steps = [
          'Inspect project imports and framework.',
          'Identify required external packages.',
          'Add only verified dependencies.'
        ];
        break;

      case 'missing_lockfile':
        risk = 'medium';
        before = 'No npm, Yarn or pnpm lockfile was detected.';
        after = 'Generate a lockfile using the package manager selected for the project.';
        steps = [
          'Confirm the intended package manager.',
          'Review package.json dependencies.',
          'Generate and commit the corresponding lockfile.'
        ];
        break;

      case 'missing_tsconfig':
        risk = 'medium';
        before = 'TypeScript dependency is present but tsconfig.json was not detected.';
        after = 'Create a TypeScript configuration suited to the framework.';
        steps = [
          'Identify the framework and build tool.',
          'Choose compatible TypeScript compiler options.',
          'Validate the configuration with the project.'
        ];
        break;
    }

    recommendations.push({
      id: 'rec_' + finding.id,
      findingId: finding.id,
      title: finding.title,
      description: finding.description,
      recommendation: finding.description,
      affectedFile: finding.file || packageFile,
      affectedLine: null,
      risk,
      actionType: 'manual',
      before,
      after,
      requiresApproval: true,
      automaticallyApplicable: false,
      steps
    });
  }

  return recommendations;
}

function analyzeProject(pkg, files) {
  const findings = [];
  const warnings = [];
  const infos = [];

  const packageFile = findPackageFile(files);
  const validPkg = safeObject(pkg);
  const dependencies = getDependencies(validPkg);
  const scripts = safeObject(validPkg.scripts);
  const deps = safeObject(validPkg.dependencies);
  const devDeps = safeObject(validPkg.devDependencies);

  if (!packageFile) {
    findings.push(makeFinding(
      'missing_package_json',
      'Missing package.json',
      'No package.json file was detected.',
      'warning',
      'package.json'
    ));
  } else {
    if (!validPkg.name) {
      findings.push(makeFinding(
        'missing_name',
        'Missing Project Name',
        'The package.json name field is missing.',
        'warning',
        packageFile
      ));
    }

    if (!scripts.start) {
      findings.push(makeFinding(
        'missing_start_script',
        'Missing Start Script',
        'No start script was detected in package.json.',
        'warning',
        packageFile
      ));
    }

    if (!scripts.dev) {
      findings.push(makeFinding(
        'missing_dev_script',
        'Missing Development Script',
        'No dev script was detected in package.json.',
        'info',
        packageFile
      ));
    }

    if (!scripts.test) {
      findings.push(makeFinding(
        'missing_test_script',
        'Missing Test Script',
        'No test script was detected in package.json.',
        'info',
        packageFile
      ));
    }

    if (deps.react && deps['react-dom'] &&
        deps.react !== deps['react-dom']) {
      findings.push(makeFinding(
        'react_version_mismatch',
        'React Version Range Difference',
        'React and React DOM declare different version ranges. This is a review warning, not proof of incompatibility.',
        'warning',
        packageFile
      ));
    }

    if (dependencies.expo && !dependencies.react) {
      findings.push(makeFinding(
        'expo_missing_react',
        'Expo React Dependency Not Detected',
        'Expo is declared but React is not listed in dependencies.',
        'warning',
        packageFile
      ));
    }

    if (dependencies.next && !dependencies.react) {
      findings.push(makeFinding(
        'next_missing_react',
        'Next.js React Dependency Not Detected',
        'Next.js is declared but React is not listed in dependencies.',
        'warning',
        packageFile
      ));
    }

    if (Object.keys(dependencies).length === 0) {
      findings.push(makeFinding(
        'no_dependencies',
        'No Dependencies Detected',
        'No dependencies were found in package.json.',
        'info',
        packageFile
      ));
    }

    if (dependencies.typescript && !files.some(f =>
      f === 'tsconfig.json' || f.endsWith('/tsconfig.json')
    )) {
      findings.push(makeFinding(
        'missing_tsconfig',
        'TypeScript Configuration Not Detected',
        'TypeScript is listed but tsconfig.json was not found.',
        'info',
        'tsconfig.json'
      ));
    }
  }

  const hasLockfile = files.some(f =>
    /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(f)
  );

  if (packageFile && Object.keys(dependencies).length > 0 && !hasLockfile) {
    findings.push(makeFinding(
      'missing_lockfile',
      'Lockfile Not Detected',
      'Dependencies exist but no npm, Yarn or pnpm lockfile was detected.',
      'info',
      'package-lock.json'
    ));
  }

  for (const finding of findings) {
    if (finding.severity === 'warning') warnings.push(finding);
    else infos.push(finding);
  }

  const score = Math.max(
    0,
    100 - warnings.length * 15 - infos.length * 5
  );

  let status = 'Healthy';
  if (score < 50) status = 'Needs Attention';
  else if (score < 80) status = 'Review Recommended';

  const recommendations = buildProjectRecommendations(
    findings,
    validPkg,
    files
  );

  return {
    score,
    status,
    findings,
    warnings,
    infos,
    recommendations,
    summary: {
      totalFindings: findings.length,
      warnings: warnings.length,
      informational: infos.length
    },
    disclaimer: 'Health score is a heuristic based on static file inspection. It does not represent a successful build, test or runtime verification.'
  };
}

function detectFramework(pkg) {
  const deps = getDependencies(pkg);

  if (deps.expo) return 'Expo / React Native';
  if (deps.next) return 'Next.js';
  if (deps.react) return 'React';
  if (deps.vue) return 'Vue';
  if (deps.angular || deps['@angular/core']) return 'Angular';
  if (deps.express) return 'Node.js / Express';
  if (deps.typescript) return 'TypeScript';
  return 'Node.js / npm';
}

function scanProject(base64, filename) {
  if (typeof base64 !== 'string' || !base64.trim()) {
    throw new Error('A ZIP file is required.');
  }

  if (base64.length > Math.ceil(MAX_ZIP * 1.5)) {
    throw new Error('ZIP file exceeds the 5MB upload limit.');
  }

  const cleaned = base64.replace(/^data:application\/zip;base64,/, '');

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new Error('Invalid ZIP base64 data.');
  }

  const buffer = Buffer.from(cleaned, 'base64');

  if (!buffer.length || buffer.length > MAX_ZIP) {
    throw new Error('ZIP file exceeds the 5MB upload limit or is empty.');
  }

  if (buffer.length < 4 ||
      buffer[0] !== 0x50 ||
      buffer[1] !== 0x4b) {
    throw new Error('Invalid ZIP file signature.');
  }

  let zip;

  try {
    zip = new AdmZip(buffer);
  } catch (err) {
    throw new Error('Unable to read ZIP archive.');
  }

  const entries = zip.getEntries();

  if (entries.length > MAX_FILES) {
    throw new Error('ZIP contains too many files.');
  }

  let totalSize = 0;
  const files = [];
  const contents = new Map();

  for (const entry of entries) {
    if (entry.isDirectory) continue;

    const name = entry.entryName.replace(/\\/g, '/');

    if (
      name.startsWith('/') ||
      /^[A-Za-z]:/.test(name) ||
      name.split('/').includes('..')
    ) {
      throw new Error('ZIP contains an unsafe file path.');
    }

    const size = Number(entry.header.size || 0);
    totalSize += size;

    if (totalSize > MAX_UNCOMPRESSED) {
      throw new Error('ZIP uncompressed content exceeds the 30MB limit.');
    }

    files.push(name);

    if (size > MAX_FILE_SIZE) continue;

    const basename = path.posix.basename(name);

    if (
      basename === 'package.json' ||
      basename === 'tsconfig.json' ||
      basename === 'app.json' ||
      basename === 'app.config.js' ||
      basename === 'vite.config.js' ||
      basename === 'next.config.js' ||
      basename === 'webpack.config.js'
    ) {
      try {
        contents.set(name, entry.getData().toString('utf8'));
      } catch (err) {
        // Ignore unreadable optional files.
      }
    }
  }

  const packageFile = findPackageFile(files);
  let pkg = {};

  if (packageFile && contents.has(packageFile)) {
    try {
      pkg = JSON.parse(contents.get(packageFile));
    } catch (err) {
      throw new Error('package.json contains invalid JSON.');
    }

    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
      throw new Error('package.json must contain a JSON object.');
    }
  }

  const framework = detectFramework(pkg);
  const dependencies = getDependencies(pkg);
  const scripts = safeObject(pkg.scripts);

  const analysis = analyzeProject(pkg, files);

  return {
    success: true,
    version: VERSION,
    filename: filename || 'project.zip',
    project: {
      name: pkg.name || 'Unknown Project',
      version: pkg.version || 'Not specified',
      framework,
      packageManager: files.some(f => f.endsWith('pnpm-lock.yaml'))
        ? 'pnpm'
        : files.some(f => f.endsWith('yarn.lock'))
          ? 'Yarn'
          : files.some(f => f.endsWith('package-lock.json'))
            ? 'npm'
            : 'Not detected',
      fileCount: files.length,
      dependencyCount: Object.keys(dependencies).length,
      scripts: Object.keys(scripts)
    },
    diagnosis: {
      ...analysis,
      fixRecommendations: analysis.recommendations
    },
    fixRecommendations: analysis.recommendations,
    disclaimer: 'DevMate performed static ZIP inspection only. It did not execute project code, install packages, run builds or modify project files.'
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return send(res, 200, {
      success: true,
      service: 'DevMate',
      version: VERSION,
      status: 'healthy',
      features: [
        'Build & Error Doctor',
        'Project Scanner',
        'Structured Fix Recommendations',
        'Risk Classification',
        'Approval Workflow Compatibility'
      ],
      analysis: 'Static only',
      timestamp: new Date().toISOString()
    });
  }

  if (req.method === 'GET' &&
      (url.pathname === '/' || url.pathname === '/index.html')) {
    const indexPath = path.join(ROOT, 'index.html');

    if (!fs.existsSync(indexPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('DevMate dashboard not found.');
    }

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });

    return fs.createReadStream(indexPath).pipe(res);
  }

  if (
    req.method === 'POST' &&
    (url.pathname === '/api/diagnose' || url.pathname === '/api/scan')
  ) {
    if (!rateLimit(req, res)) return;

    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      return send(res, 415, {
        success: false,
        error: 'Content-Type must be application/json.'
      });
    }

    try {
      const bodyText = await readBody(req, res);
      if (res.writableEnded) return;

      let body;

      try {
        body = JSON.parse(bodyText || '{}');
      } catch (err) {
        return send(res, 400, {
          success: false,
          error: 'Invalid JSON request body.'
        });
      }

      if (url.pathname === '/api/diagnose') {
        const log = typeof body.log === 'string' ? body.log : '';

        if (!log.trim()) {
          return send(res, 400, {
            success: false,
            error: 'Diagnostic log is required.'
          });
        }

        if (log.length > 100000) {
          return send(res, 413, {
            success: false,
            error: 'Diagnostic log exceeds the 100KB limit.'
          });
        }

        return send(res, 200, diagnose(log, body.environment));
      }

      if (url.pathname === '/api/scan') {
        const result = scanProject(body.zip, body.filename);
        return send(res, 200, result);
      }
    } catch (err) {
      return send(res, 400, {
        success: false,
        error: err.message || 'Request could not be processed.'
      });
    }
  }

  send(res, 404, {
    success: false,
    error: 'Route not found.'
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DevMate v${VERSION} running on port ${PORT}`);
});
