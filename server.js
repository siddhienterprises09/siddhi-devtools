
'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const { diagnoseProject } = require('./bin/project-diagnose');
const { createSmartFixEngine } = require('./bin/smart-fix');
const { Pool } = require('pg');
const { buildDatabasePoolConfig } = require('./database/pool-config');
const { isLoopbackRequest } = require('./security/local-request');
const { consumeRateLimit, cleanupRateLimitCounters } = require('./security/rate-limit');
const { getClientIp } = require('./security/client-ip');
const { getAuthRateLimitPolicy } = require('./security/auth-rate-limit');
const { hasActiveProSubscription, findActiveProSubscription } = require('./security/subscription-access');
const auth = require('./auth');
const { createPaymentOrder, recoverPaymentOrder, isCurrentProPrice } = require('./payments/order-service');
const { handleRazorpayWebhook } = require('./payments/webhook-service');
const { queueProActivation } = require('./payments/activation-service');
const { startEmailWorker } = require('./payments/email-worker');
let stopPaymentEmailWorker = () => {};
const dbPoolConfig = buildDatabasePoolConfig(process.env);
const dbPool = dbPoolConfig ? new Pool(dbPoolConfig) : null;
const { applyAiPatches, checkUndefinedIdentifiers } = require('./bin/ai-patch');
const smartFix = createSmartFixEngine();

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;

const ACCESS_KEY_FILE = path.join(ROOT, '.devmate-access-key');
let DEVMATE_ACCESS_KEY = process.env.DEVMATE_ACCESS_KEY || '';

if (!DEVMATE_ACCESS_KEY && fs.existsSync(ACCESS_KEY_FILE)) {
  DEVMATE_ACCESS_KEY = fs.readFileSync(ACCESS_KEY_FILE, 'utf8').trim();
}

if (!/^[a-f0-9]{64}$/i.test(DEVMATE_ACCESS_KEY)) {
  if (process.env.DEVMATE_ACCESS_KEY) {
    throw new Error('Invalid DEVMATE_ACCESS_KEY format.');
  }

  DEVMATE_ACCESS_KEY = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(ACCESS_KEY_FILE, DEVMATE_ACCESS_KEY, { mode: 0o600 });
}
const VERSION = '1.8.6';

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
    id: 'npm-dependency-conflict',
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
  const ip = getClientIp(req);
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

function openWindowsPicker(kind, initialDirectory) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      return reject(new Error('Windows Browse is available only in the local Windows app.'));
    }

    const powershell = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );

    const script = kind === 'folder'
      ? "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::EnableVisualStyles(); $owner = New-Object System.Windows.Forms.Form; $owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow; $owner.Size = New-Object System.Drawing.Size(1,1); $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen; $owner.Show(); $owner.Activate(); [System.Windows.Forms.Application]::DoEvents(); $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Select your project folder'; $d.ShowNewFolderButton = $false; if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($d.SelectedPath) }"
      : "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::EnableVisualStyles(); $owner = New-Object System.Windows.Forms.Form; $owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow; $owner.Size = New-Object System.Drawing.Size(1,1); $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen; $owner.Show(); $owner.Activate(); [System.Windows.Forms.Application]::DoEvents(); $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = 'Select a project source file'; $d.InitialDirectory = $env:DEVMATE_PICKER_ROOT; $d.Filter = 'Source and configuration files (*.*)|*.*'; $d.CheckFileExists = $true; $d.Multiselect = $false; if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($d.FileName) }";

    const child = spawn(powershell, [
      '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script
    ], {
      windowsHide: false,
      env: Object.assign({}, process.env, {
        DEVMATE_PICKER_ROOT: initialDirectory || ''
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error('Windows picker timed out.'));
      }
    }, 120000);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('Could not open Windows picker: ' + error.message));
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        return reject(new Error((stderr.trim() || 'Windows picker failed.').slice(0, 500)));
      }
      resolve(stdout.trim());
    });
  });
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
       resolve(null);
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

function readRawBody(req, res, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on('data', chunk => {
      if (rejected) return;
      size += chunk.length;
      if (size > maxBytes) {
        rejected = true;
        send(res, 413, { success: false, error: 'Webhook body exceeds the allowed size.' });
        chunks.length = 0;
        req.resume();
        resolve(null);
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    req.on('end', () => {
      if (!rejected) resolve(Buffer.concat(chunks, size));
    });
    req.on('aborted', () => {
      if (!rejected) reject(new Error('Webhook request was aborted.'));
    });
    req.on('error', error => {
      if (!rejected) reject(error);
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

function diagnose(log, environment) {  const matches = [];  for (const rule of RULES) {    if (rule.pattern.test(log)) {      const ids = {'missing_npm_script':'missing-script','module_not_found':'module-not-found','gradle_build':'gradle-build','git_error':'git-error'};      matches.push({id:ids[rule.id]||rule.id,title:rule.title,cause:rule.cause,nextStep:rule.nextStep,suggestedCommand:rule.command,confidence:rule.confidence,risk:rule.risk});    }  }  const lineInfo = getLineInfo(log);  const primary = matches[0] || null;  const packageMatches = [];  const packagePattern = /(@[a-z0-9._-]+\/[a-z0-9._-]+|[a-z0-9._-]+)@(\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?)/gi;  let packageMatch;  while ((packageMatch = packagePattern.exec(log)) !== null) {    if (!packageMatches.some(x => x.name === packageMatch[1])) packageMatches.push({name:packageMatch[1],version:packageMatch[2]});  }  let packageName = null;  let packageVersion = null;  const found = log.match(/Found:\s*([@a-z0-9._/-]+)@(\d+\.\d+\.\d+)/i);  if (found) { packageName=found[1]; packageVersion=found[2]; }  else if (packageMatches.length) { packageName=packageMatches[0].name; packageVersion=packageMatches[0].version; }  const detailsFile = lineInfo.file;  const details = {    package:packageName,    version:packageVersion,    packages:packageMatches,    file:detailsFile,    line:lineInfo.line,    column:lineInfo.column,    relevantLines:log.split(/\r?\n/).filter(x=>/error|failed|cannot|missing|exception|warning|resolve/i.test(x)).slice(0,12),    logLength:log.length,    staticAnalysis:true  };  const recommendations = buildDiagnosticRecommendations(primary ? RULES.find(r=>r.id===primary.id || ({'missing-script':'missing_npm_script','module-not-found':'module_not_found','gradle-build':'gradle_build','git-error':'git_error'}[primary.id]===r.id)) : null,lineInfo);  return {    success:true,    version:VERSION,    id:primary ? primary.id : 'unknown-error',    environment:environment || 'Auto Detect',    detected:Boolean(primary),    title:primary ? primary.title : 'No Known Error Pattern Detected',    cause:primary ? primary.cause : 'The supplied log did not match a currently supported diagnostic pattern.',    nextStep:primary ? primary.nextStep : 'Review the complete error message and provide the relevant build or runtime log.',    suggestedCommand:primary ? primary.suggestedCommand : null,    confidence:primary ? primary.confidence : 'Low',    risk:primary ? primary.risk : 'unknown',    file:lineInfo.file,    line:lineInfo.line,    column:lineInfo.column,    matches,    recommendations,    details,    disclaimer:'DevMate uses rule-based log analysis. Suggestions are not proof that a fix will work. Review changes and verify them in your own environment.'  };}function safeObject(value) {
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

  // Razorpay webhooks authenticate with the provider HMAC over the exact raw
  // request bytes. This exact POST route is exempt from the browser API key;
  // no other API route is exempted.
  if (url.pathname === '/api/payments/razorpay-webhook') {
    if (req.method !== 'POST') return send(res, 405, { success: false, error: 'Method not allowed.' });
    if (!dbPool) return send(res, 503, { success: false, error: 'Payment service unavailable.' });
    if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      return send(res, 415, { success: false, error: 'Use application/json.' });
    }
    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > 1024 * 1024) {
      return send(res, 413, { success: false, error: 'Webhook body exceeds the allowed size.' });
    }
    if (!rateLimit(req, res)) return;
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return send(res, 503, { success: false, error: 'Webhook verification is not configured.' });
    const signature = req.headers['x-razorpay-signature'];
    const eventId = req.headers['x-razorpay-event-id'];
    try {
      const rawBody = await readRawBody(req, res);
      if (!rawBody || res.writableEnded) return;
      const result = await handleRazorpayWebhook({
        pool: dbPool, rawBody, signature, secret, eventId
      });
      return send(res, result.status, result.body);
    } catch (error) {
      console.error('Razorpay webhook processing failed:', error.message);
      return send(res, 503, { success: false, error: 'Webhook processing is temporarily unavailable.' });
    }
  }

  if (
    url.pathname.startsWith('/api/') &&
    !(req.method === 'GET' && url.pathname === '/api/health') &&
    url.pathname !== '/api/payments/razorpay-webhook' &&
    ![
      '/api/auth/register',
      '/api/auth/login',
      '/api/auth/logout',
      '/api/auth/me',
      '/api/auth/verify',
      '/api/auth/resend-verification'
    ].includes(url.pathname)
  ) {
    const suppliedKey = req.headers['x-devmate-key'];
    const suppliedBuffer = Buffer.from(
      typeof suppliedKey === 'string' ? suppliedKey : ''
    );
    const expectedBuffer = Buffer.from(DEVMATE_ACCESS_KEY);

    if (
      suppliedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)
    ) {
      return send(res, 401, {
        success: false,
        error: 'Unauthorized. Enter the DevMate access key.'
      });
    }
  }

  if (
    req.method === 'GET' &&
    (url.pathname === '/api/local-picker/folder' || url.pathname === '/api/local-picker/file')
  ) {
    if (!rateLimit(req, res)) return;
    if (!isLoopbackRequest(req)) {
      return send(res, 403, {
        success: false,
        error: 'Windows picker is restricted to this computer. Use the online folder upload on Render.'
      });
    }

    try {
      if (url.pathname === '/api/local-picker/folder') {
        const selectedPath = await openWindowsPicker('folder');
        if (!selectedPath) {
          return send(res, 200, { success: true, cancelled: true });
        }
        const realPath = fs.realpathSync(selectedPath);
        if (!fs.statSync(realPath).isDirectory()) {
          return send(res, 400, { success: false, error: 'Selected path is not a folder.' });
        }
        return send(res, 200, { success: true, path: realPath });
      }

      const requestedRoot = url.searchParams.get('projectPath') || '';
      if (!path.isAbsolute(requestedRoot) || !fs.existsSync(requestedRoot)) {
        return send(res, 400, { success: false, error: 'Enter or browse to a valid project folder first.' });
      }
      const projectRoot = fs.realpathSync(requestedRoot);
      if (!fs.statSync(projectRoot).isDirectory()) {
        return send(res, 400, { success: false, error: 'Project path is not a folder.' });
      }

      const selectedFile = await openWindowsPicker('file', projectRoot);
      if (!selectedFile) {
        return send(res, 200, { success: true, cancelled: true });
      }

      const realFile = fs.realpathSync(selectedFile);
      const relativePath = path.relative(projectRoot, realFile);
      if (!relativePath || relativePath === '..' || relativePath.startsWith('..' + path.sep) || path.isAbsolute(relativePath)) {
        return send(res, 403, { success: false, error: 'Select a file inside the chosen project folder.' });
      }
      const stat = fs.statSync(realFile);
      if (!stat.isFile() || stat.size > MAX_FILE_SIZE) {
        return send(res, 400, { success: false, error: 'Select a regular source file no larger than 1 MB.' });
      }
      return send(res, 200, {
        success: true,
        relativePath: relativePath.split(path.sep).join('/')
      });
    } catch (error) {
      return send(res, 500, {
        success: false,
        error: error.message || 'Windows picker failed.'
      });
    }
  }


  // Razorpay Sandbox payment APIs
  if (url.pathname.startsWith('/api/payments/')) {
    if (!dbPool) return send(res, 503, {success:false,error:'Payment service unavailable.'});
    if (req.method !== 'POST') return send(res,405,{success:false,error:'Method not allowed.'});

    const origin = req.headers.origin;
    const host = req.headers.host;
    const protocol = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    let validOrigin = false;
    try {
      validOrigin = Boolean(origin && host &&
        (protocol === 'http' || protocol === 'https') &&
        new URL(origin).origin === protocol + '://' + host);
    } catch {}

    if (!validOrigin) return send(res,403,{success:false,error:'Request origin could not be verified.'});
    if (req.headers['content-type']?.split(';')[0] !== 'application/json')
      return send(res,415,{success:false,error:'Use application/json.'});
    if (!rateLimit(req,res)) return;

    const paymentUser = await auth.currentUser(dbPool,req);
    if (!paymentUser) return send(res,401,{
      success:false,code:'LOGIN_REQUIRED',error:'Please log in before purchasing Pro.'
    });

    const raw = await readBody(req,res);
    if (raw === null || res.writableEnded) return;
    let body;
    try { body = JSON.parse(raw); }
    catch { return send(res,400,{success:false,error:'Invalid JSON.'}); }
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return send(res,400,{success:false,error:'Invalid request data.'});

    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret)
      return send(res,503,{success:false,code:'PAYMENT_NOT_CONFIGURED',
        error:'Razorpay Sandbox keys are not configured.'});

    const authorization = 'Basic ' +
      Buffer.from(keyId + ':' + keySecret).toString('base64');

    if (url.pathname === '/api/payments/create-order') {
      try {
        const result = await createPaymentOrder({
          pool: dbPool,
          userId: paymentUser.id,
          keyId,
          keySecret
        });
        return send(res, result.status, result.body);
      } catch (error) {
        console.error('Payment order record could not be prepared:', error.message);
        return send(res, 503, {
          success: false,
          code: 'PAYMENT_DATABASE_UNAVAILABLE',
          error: 'Payment service could not prepare a recoverable order. No provider order was requested.'
        });
      }
    }

    if (url.pathname === '/api/payments/recover-order') {
      if (typeof body.receipt !== 'string') {
        return send(res, 400, { success: false, error: 'A payment recovery receipt is required.' });
      }
      try {
        const result = await recoverPaymentOrder({
          pool: dbPool,
          userId: paymentUser.id,
          receipt: body.receipt,
          keyId,
          keySecret
        });
        return send(res, result.status, result.body);
      } catch (error) {
        console.error('Payment order recovery failed:', error.message);
        return send(res, 503, {
          success: false,
          code: 'PAYMENT_RECOVERY_DATABASE_UNAVAILABLE',
          error: 'Payment recovery is temporarily unavailable. Retry later.'
        });
      }
    }

    if (url.pathname === '/api/payments/verify') {
      try {
      const orderId = body.orderId || body.razorpay_order_id;
      const paymentId = body.paymentId || body.razorpay_payment_id;
      const signature = body.signature || body.razorpay_signature;

      if (
        typeof orderId !== 'string' || !/^order_[A-Za-z0-9]+$/.test(orderId) ||
        typeof paymentId !== 'string' || !/^pay_[A-Za-z0-9]+$/.test(paymentId) ||
        typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)
      ) {
        return send(res,400,{success:false,error:'Invalid verification data.'});
      }

      const result = await dbPool.query(
        `SELECT id,amount_paise,currency,status,provider_payment_id
         FROM payments
         WHERE user_id=$1 AND provider='razorpay' AND provider_order_id=$2
         LIMIT 1`,
        [paymentUser.id,orderId]
      );
      const payment = result.rows[0];
      if (!payment) return send(res,404,{success:false,error:'Payment order not found.'});

      const expected = crypto.createHmac('sha256',keySecret)
        .update(orderId + '|' + paymentId).digest('hex');
      const a = Buffer.from(expected,'hex');
      const b = Buffer.from(signature,'hex');

      if (a.length !== b.length || !crypto.timingSafeEqual(a,b))
        return send(res,400,{success:false,error:'Signature verification failed.'});

      if (!isCurrentProPrice(payment)) {
        return send(res,409,{
          success:false,
          code:'PAYMENT_ORDER_PRICE_CHANGED',
          error:'This pending payment uses an older amount or currency and cannot activate the current Pro plan; contact support for reconciliation.'
        });
      }

      let remote;
      try {
        const response = await fetch(
          'https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId),
          {headers:{Authorization:authorization},signal:AbortSignal.timeout(20000)}
        );
        remote = await response.json().catch(()=>({}));
        if (!response.ok)
          return send(res,502,{success:false,error:'Razorpay verification unavailable.'});
      } catch {
        return send(res,502,{success:false,error:'Could not contact Razorpay.'});
      }

      if (
        remote.id !== paymentId ||
        remote.order_id !== orderId ||
        remote.status !== 'captured' ||
        Number(remote.amount) !== Number(payment.amount_paise) ||
        remote.currency !== payment.currency
      ) {
        return send(res,400,{success:false,error:'Payment is not captured or details do not match.'});
      }

      const client = await dbPool.connect();
      try {
        await client.query('BEGIN');
        const lockedUser = await client.query(
          'SELECT id,email FROM users WHERE id=$1 FOR UPDATE',
          [paymentUser.id]
        );
        const activationEmail = lockedUser.rows[0]?.email;
        if (typeof activationEmail !== 'string' || !activationEmail) {
          throw new Error('Payment owner email is unavailable for activation receipt.');
        }
        const locked = await client.query(
          'SELECT status,provider_payment_id,amount_paise,currency FROM payments WHERE id=$1 AND user_id=$2 FOR UPDATE',
          [payment.id,paymentUser.id]
        );
        const current = locked.rows[0];

        if (!current) throw new Error('Payment record not found.');
        if (!isCurrentProPrice(current)) {
          await client.query('ROLLBACK');
          return send(res,409,{
            success:false,
            code:'PAYMENT_ORDER_PRICE_CHANGED',
            error:'This pending payment uses an older amount or currency and cannot activate the current Pro plan; contact support for reconciliation.'
          });
        }
        if (current.status === 'verified') {
          if (current.provider_payment_id !== paymentId) {
            await client.query('ROLLBACK');
            return send(res,409,{success:false,error:'Order already used.'});
          }
          await queueProActivation(client, {
            userId: paymentUser.id,
            paymentId: payment.id,
            email: activationEmail
          });
          await client.query('COMMIT');
          return send(res,200,{
            success:true,alreadyVerified:true,emailQueued:true,plan:'pro',days:30
          });
        }

        const updated = await client.query(
          `UPDATE payments SET status='verified',provider_payment_id=$1
           WHERE id=$2 AND status='pending'`,
          [paymentId,payment.id]
        );
        if (updated.rowCount !== 1) throw new Error('Payment update failed.');

        await queueProActivation(client, {
          userId: paymentUser.id,
          paymentId: payment.id,
          email: activationEmail
        });
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(()=>{});
        throw error;
      } finally {
        client.release();
      }

      return send(res,200,{
        success:true,plan:'pro',days:30,
        message:'DevMate Pro activated for 30 days.'
      });
      } catch (error) {
        console.error('Payment verification failed:', error && error.message ? error.message : 'Unknown error');
        return send(res,503,{
          success:false,
          code:'PAYMENT_VERIFICATION_UNAVAILABLE',
          error:'Payment verification is temporarily unavailable. Your payment status has not been confirmed. Please retry verification.'
        });
      }
    }

    return send(res,404,{success:false,error:'Payment route not found.'});
  }

  if (url.pathname.startsWith('/api/cli/')) {
    if (!dbPool) return send(res, 503, { success: false, error: 'Account service unavailable.' });

    try {
      if (req.method === 'POST' && url.pathname === '/api/cli/token') {
        const origin = req.headers.origin;
        const host = req.headers.host;
        const protocol = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
        let validOrigin = false;
        try {
          validOrigin = Boolean(origin && host &&
            (protocol === 'http' || protocol === 'https') &&
            new URL(origin).origin === protocol + '://' + host);
        } catch { validOrigin = false; }
        if (!validOrigin) return send(res, 403, { success: false, error: 'Request origin could not be verified.' });
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
          return send(res, 415, { success: false, error: 'Use application/json.' });
        }
        if (!rateLimit(req, res)) return;
        const raw = await readBody(req, res);
        if (raw === null) return;
        let body;
        try { body = JSON.parse(raw); } catch {
          return send(res, 400, { success: false, error: 'Invalid JSON.' });
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return send(res, 400, { success: false, error: 'Invalid request data.' });
        }
        const user = await auth.currentUser(dbPool, req);
        if (!user) return send(res, 401, { success: false, error: 'Sign in to your DevMate account in the browser first.' });
        const issued = await auth.createCliToken(dbPool, user, body.label);
        return send(res, 201, {
          success: true,
          token: issued.token,
          expiresAt: issued.expiresAt,
          warning: 'Copy this token now. It will not be shown again.'
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/cli/me') {
        const user = await auth.currentCliUser(dbPool, req);
        if (!user) return send(res, 401, { success: false, error: 'CLI token is invalid, expired or revoked.' });
        const sub = await dbPool.query(
          `SELECT plan, status, starts_at, expires_at
           FROM subscriptions WHERE user_id = $1
           ORDER BY expires_at DESC NULLS LAST, id DESC`,
          [user.id]
        );
        const row = findActiveProSubscription(sub.rows);
        const isPro = Boolean(row);
        return send(res, 200, {
          success: true,
          user: { id: user.id, email: user.email },
          subscription: {
            plan: isPro ? 'pro' : 'free',
            isPro,
            expiresAt: row ? row.expires_at : null
          }
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/cli/revoke') {
        if (!rateLimit(req, res)) return;
        const result = await auth.revokeCliToken(dbPool, req);
        return send(res, result.status, result);
      }

      return send(res, 404, { success: false, error: 'CLI route not found.' });
    } catch (error) {
      console.error('CLI authentication request failed:', error.message);
      return send(res, 500, { success: false, error: 'CLI authentication request failed.' });
    }
  }

  if (url.pathname.startsWith('/api/auth/')) {
    if (!dbPool) return send(res, 503, { success: false, error: 'Account service unavailable.' });

    try {
      if (req.method === 'GET' && url.pathname === '/api/auth/me') {
        const user = await auth.currentUser(dbPool, req);

        if (!user) {
          return send(res, 200, {
            success: true,
            user: null,
            subscription: null
          });
        }

        const result = await dbPool.query(
          `SELECT plan, status, starts_at, expires_at
           FROM subscriptions
           WHERE user_id = $1 AND plan = 'pro' AND status = 'active'
           ORDER BY expires_at DESC, id DESC`,
          [user.id]
        );

        const row = findActiveProSubscription(result.rows);
        const validPro = Boolean(row);

        return send(res, 200, {
          success: true,
          user,
          subscription: {
            plan: validPro ? 'pro' : 'free',
            status: row ? row.status : 'inactive',
            startsAt: row ? row.starts_at : null,
            expiresAt: row ? row.expires_at : null,
            isPro: validPro
          }
        });
      }

      if (req.method !== 'POST') {
        return send(res, 405, { success: false, error: 'Method not allowed.' });
      }

      const origin = req.headers.origin;
      const host = req.headers.host;
      const protocol = String(req.headers['x-forwarded-proto'] || 'http')
        .split(',')[0].trim();

      let validOrigin = false;
      try {
        validOrigin = Boolean(
          origin &&
          host &&
          (protocol === 'http' || protocol === 'https') &&
          new URL(origin).origin === protocol + '://' + host
        );
      } catch {
        validOrigin = false;
      }

      if (!validOrigin) {
        return send(res, 403, {
          success: false,
          error: 'Request origin could not be verified.'
        });
      }

      if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return send(res, 415, { success: false, error: 'Use application/json.' });
      }

      // Login has its own dedicated shared PostgreSQL limiter in auth.login().
      // Apply route-specific protection only to registration, verification
      // and resend endpoints; unknown auth routes are not counted.
      const authPolicy = getAuthRateLimitPolicy(url.pathname);
      if (authPolicy) {
        const authIp = getClientIp(req);
        try {
          const allowed = await consumeRateLimit(
            dbPool,
            'auth-route:' + url.pathname + ':' + authIp,
            authPolicy.limit,
            authPolicy.windowMs
          );
          if (!allowed) {
            return send(res, 429, {
              success: false,
              error: 'Too many requests. Please try again later.'
            });
          }
        } catch (error) {
          console.error('Authentication rate-limit check failed:', error.message);
          return send(res, 503, {
            success: false,
            error: 'Account protection is temporarily unavailable. Please try again.'
          });
        }
      }

      if (!rateLimit(req, res)) return;

      const raw = await readBody(req, res);
      if (raw === null) return;

      let body;
      try { body = JSON.parse(raw); }
      catch { return send(res, 400, { success: false, error: 'Invalid JSON.' }); }

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return send(res, 400, { success: false, error: 'Invalid request data.' });
      }

      if (url.pathname === '/api/auth/register') {
        const result = await auth.register(dbPool, body.email, body.password);
        return send(res, result.status, result);
      }

      if (url.pathname === '/api/auth/login') {
        const result = await auth.login(dbPool, req, res, body.email, body.password);
        return send(res, result.status, result);
      }

      if (url.pathname === '/api/auth/verify') {
        const result = await auth.verifyEmail(dbPool, body.token);
        return send(res, result.status, result);
      }

      if (url.pathname === '/api/auth/resend-verification') {
        const result = await auth.resendVerification(dbPool, body.email);
        return send(res, result.status, result);
      }

      if (url.pathname === '/api/auth/logout') {
        const result = await auth.logout(dbPool, req, res);
        return send(res, result.status, result);
      }

      return send(res, 404, { success: false, error: 'Route not found.' });
    } catch (error) {
      console.error('Authentication request failed:', error.message);
      return send(res, 500, { success: false, error: 'Account request failed.' });
    }
  }



  if (url.pathname === '/api/project/create-zip' && req.method === 'POST') {
    try {


      const origin = req.headers.origin;
      const protocol = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
      const host = req.headers.host;
      if (!origin || !host || new URL(origin).origin !== protocol + '://' + host) {
        return send(res, 403, { error: 'Request origin not allowed.' });
      }

      if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
        return send(res, 415, { error: 'JSON required.' });
      }

      rateLimit(req, res);
      if (res.writableEnded) return;


      const raw = await readBody(req, res);
      if (raw === null || res.writableEnded) return;

      let body;
      try {
        body = JSON.parse(raw);
      } catch (_) {
        return send(res, 400, { error: 'Invalid JSON.' });
      }

      const name = String(body.projectName || '').trim();
      const template = String(body.template || 'basic');

      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name)) {
        return send(res, 400, { error: 'Invalid project name.' });
      }
      if (!['basic', 'express', 'professional'].includes(template)) {
        return send(res, 400, { error: 'Invalid template.' });
      }

      const zip = new AdmZip();
      const nl = String.fromCharCode(10);

      const pkg = {
        name: name.toLowerCase(),
        version: '1.0.0',
        private: true,
        scripts: { start: 'node index.js' }
      };

      let app = [
        "'use strict';",
        "",
        "console.log('Hello from " + name + "!');"
      ];

      if (template === 'express') {
        pkg.dependencies = { express: '^4.21.2' };
        app = [
          "'use strict';",
          "const express = require('express');",
          "const app = express();",
          "app.use(express.json());",
          "app.get('/api/health', (req, res) => res.json({ status: 'ok' }));",
          "const port = process.env.PORT || 3000;",
          "app.listen(port, () => console.log('Server running on ' + port));"
        ];
      }

      if (template === 'professional') {
        pkg.dependencies = {
          express: '^4.21.2',
          helmet: '^8.0.0',
          dotenv: '^16.4.7'
        };
        app = [
          "'use strict';",
          "require('dotenv').config();",
          "const express = require('express');",
          "const helmet = require('helmet');",
          "const app = express();",
          "app.use(helmet());",
          "app.use(express.json());",
          "app.get('/api/health', (req, res) => res.json({ status: 'ok' }));",
          "const port = process.env.PORT || 3000;",
          "app.listen(port, () => console.log('Server running on ' + port));"
        ];
      }

      const readme = [
        '# ' + name,
        '',
        'Starter project generated by DevMate.',
        '',
        'Run npm install, then npm start.',
        'Express templates provide an API health endpoint at /api/health.'
      ].join(nl);

      zip.addFile(name + '/package.json', Buffer.from(JSON.stringify(pkg, null, 2) + nl));
      zip.addFile(name + '/index.js', Buffer.from(app.join(nl) + nl));
      zip.addFile(name + '/README.md', Buffer.from(readme + nl));
      zip.addFile(name + '/.gitignore', Buffer.from('node_modules/' + nl + '.env' + nl));

      const output = zip.toBuffer();
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="' + name + '.zip"',
        'Content-Length': output.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      return res.end(output);
    } catch (error) {
      console.error('Project ZIP creation failed:', error);
      if (!res.writableEnded) return send(res, 500, { error: 'Could not create project ZIP.' });
      return;
    }
  }

  if (url.pathname.startsWith('/api/admin/')) {
    if (!dbPool) return send(res, 503, { success: false, error: 'Account service unavailable.' });

    try {
      const admin = await auth.currentUser(dbPool, req);
      if (!admin) return send(res, 401, { success: false, error: 'Login required.' });
      if (admin.role !== 'admin') return send(res, 403, { success: false, error: 'Admin access required.' });
      if (req.method !== 'GET') return send(res, 405, { success: false, error: 'Method not allowed.' });

      const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 100);

      if (url.pathname === '/api/admin/overview') {
        const result = await dbPool.query(`
          SELECT
            (SELECT COUNT(*) FROM users) AS total_users,
            (SELECT COUNT(*) FROM subscriptions
              WHERE plan='pro' AND status='active'
              AND starts_at <= NOW() AND expires_at > NOW()) AS active_pro,
            (SELECT COUNT(*) FROM payments) AS total_payments,
            (SELECT COALESCE(SUM(amount_paise),0) FROM payments
              WHERE status='verified') AS verified_revenue_paise
        `);
        return send(res, 200, { success: true, overview: result.rows[0] });
      }

      if (url.pathname === '/api/admin/users') {
        const result = await dbPool.query(`
          SELECT u.id, u.email, u.role, u.email_verified, u.created_at,
                 s.plan, s.status, s.expires_at
          FROM users u
          LEFT JOIN LATERAL (
            SELECT plan, status, expires_at
            FROM subscriptions
            WHERE user_id = u.id
            ORDER BY created_at DESC, id DESC
            LIMIT 1
          ) s ON true
          ORDER BY u.created_at DESC
          LIMIT $1
        `, [limit]);
        return send(res, 200, { success: true, users: result.rows });
      }

      if (url.pathname === '/api/admin/payments') {
        const result = await dbPool.query(`
          SELECT p.id, p.user_id, u.email, p.provider,
                 p.provider_order_id, p.provider_payment_id,
                 p.amount_paise, p.currency, p.status, p.created_at
          FROM payments p
          JOIN users u ON u.id = p.user_id
          ORDER BY p.created_at DESC
          LIMIT $1
        `, [limit]);
        return send(res, 200, { success: true, payments: result.rows });
      }

      if (url.pathname === '/api/admin/payment-reconciliation') {
        const allowedStatuses = new Set(['open', 'in_review', 'resolved', 'closed']);
        const requestedStatus = url.searchParams.get('status');
        if (requestedStatus && !allowedStatuses.has(requestedStatus)) {
          return send(res, 400, { success: false, error: 'Invalid reconciliation status.' });
        }
        const offsetValue = Number(url.searchParams.get('offset') || 0);
        if (!Number.isSafeInteger(offsetValue) || offsetValue < 0 || offsetValue > 1000000) {
          return send(res, 400, { success: false, error: 'Invalid pagination offset.' });
        }
        const result = await dbPool.query(`
          SELECT id, event_id, event_type, payment_id,
                 provider_order_id, provider_payment_id,
                 stored_amount_paise, stored_currency,
                 provider_amount_paise, provider_currency,
                 expected_amount_paise, payment_status, reason_code,
                 review_status, reviewed_at, resolved_at, created_at, updated_at
          FROM payment_reconciliation_cases
          WHERE ($1::text IS NULL OR review_status = $1)
          ORDER BY created_at DESC, id DESC
          LIMIT $2 OFFSET $3
        `, [requestedStatus || null, limit, offsetValue]);
        return send(res, 200, {
          success: true,
          cases: result.rows,
          pagination: { limit, offset: offsetValue }
        });
      }

      return send(res, 404, { success: false, error: 'Admin endpoint not found.' });
    } catch (error) {
      console.error('Admin request failed:', error.message);
      return send(res, 500, { success: false, error: 'Admin request failed.' });
    }
  }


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
        'Approval Workflow Compatibility',
        'Local Project Diagnosis',
        'Local Ollama AI Smart Fix',
        'Smart Fix Workflow',
      ],
      analysis: 'Static only',
      timestamp: new Date().toISOString()
    });
  }
  if (req.method === 'GET' &&
    (url.pathname === '/marketing.html' || url.pathname === '/')) {
  const marketingPath = path.join(ROOT, 'marketing.html');

  if (!fs.existsSync(marketingPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('DevMate marketing page not found.');
  }

  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  });

  return fs.createReadStream(marketingPath).pipe(res);
}

if (req.method === 'GET' && url.pathname === '/index.html') {
  const indexPath = path.join(ROOT, 'index.html');    if (!fs.existsSync(indexPath)) {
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
    (url.pathname === '/api/diagnose' || url.pathname === '/api/scan' || url.pathname === '/api/local-diagnose' || url.pathname === '/api/local-ai-test' || url.pathname.startsWith('/api/smart-fix/'))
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


      if (url.pathname === '/api/local-ai-test') {
        const model = process.env.OLLAMA_MODEL || 'qwen2.5-coder:3b';
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 45000);

        try {
          const response = await fetch('http://127.0.0.1:11434/api/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              prompt: 'Reply with exactly: DEVMATE LOCAL AI OK',
              stream: false,
              options: { temperature: 0, num_predict: 30 }
            }),
            signal: controller.signal
          });

          const result = await response.json().catch(() => ({}));

          if (!response.ok) {
            return send(res, 502, {
              success: false,
              error: result.error || 'Ollama request failed.'
            });
          }

          if (typeof result.response !== 'string' || !result.response.trim()) {
            return send(res, 502, {
              success: false,
              error: 'Ollama returned an empty response.'
            });
          }

          return send(res, 200, {
            success: true,
            status: 'connected',
            model,
            response: result.response.trim()
          });
        } catch (error) {
          return send(res, 502, {
            success: false,
            error: error.name === 'AbortError'
              ? 'Local AI test timed out after 45 seconds.'
              : 'Cannot connect to local Ollama: ' + error.message
          });
        } finally {
          clearTimeout(timeout);
        }
      }

      if (url.pathname === '/api/local-diagnose') {
        if (!isLoopbackRequest(req)) {
          return send(res, 403, {
            success: false,
            code: 'LOCAL_WORKSPACE_REQUIRED',
            error: 'Local project diagnosis is available only through DevMate running on this computer.'
          });
        }
        if (typeof body.projectPath !== 'string' || !path.isAbsolute(body.projectPath)) {
          return send(res, 400, { success: false, error: 'Enter a valid absolute project path.' });
        }
        return send(res, 200, diagnoseProject(body.projectPath));
      }

      if (url.pathname.startsWith('/api/smart-fix/')) {
        if (!isLoopbackRequest(req)) {
          return send(res, 403, {
            success: false,
            code: 'LOCAL_WORKSPACE_REQUIRED',
            error: 'Smart Fix filesystem operations require DevMate running locally on this computer. Hosted workspace support is not enabled.'
          });
        }
        let smartFixUserId = 'local';
        if (dbPool) {
          const smartFixUser = await auth.currentUser(dbPool, req);
          if (!smartFixUser) return send(res, 401, { error: 'Login required for Smart Fix.' });
          smartFixUserId = String(smartFixUser.id);
        }
        const route = url.pathname;

        if (route === '/api/smart-fix/preview') {
          return send(res, 200, smartFix.preview(body.projectPath, body.changes, smartFixUserId));
        }

        if (route === '/api/smart-fix/approve') {
          if (body.approved !== true) return send(res, 400, { error: 'Explicit approval is required.' });
          return send(res, 200, smartFix.approve(body.previewId, smartFixUserId));
        }

        if (route === '/api/smart-fix/apply') {
          return send(res, 200, smartFix.apply(body.previewId, smartFixUserId));
        }

        if (route === '/api/smart-fix/rollback') {
          if (body.approved !== true) return send(res, 400, { error: 'Explicit rollback approval is required.' });
          return send(res, 200, smartFix.rollback(body.transactionId, smartFixUserId));
        }

        if (route === '/api/smart-fix/read-file' || route === '/api/smart-fix/ai-generate') {
          if (typeof body.projectPath !== 'string' || !path.isAbsolute(body.projectPath)) {
            return send(res, 400, { error: 'Enter a valid absolute project path.' });
          }
          if (typeof body.path !== 'string' || !body.path.trim() || path.isAbsolute(body.path)) {
            return send(res, 400, { error: 'Enter a valid relative file path.' });
          }

          const root = fs.realpathSync(body.projectPath);
          if (!fs.statSync(root).isDirectory()) throw new Error('Project path is not a directory.');

          const parts = body.path.replace(/\\/g, '/').split('/');
          if (parts.some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
            throw new Error('Unsafe file path.');
          }

          let target = root;
          for (const part of parts) {
            target = path.join(target, part);
            if (fs.lstatSync(target).isSymbolicLink()) throw new Error('Symbolic links are not allowed.');
          }

          const resolved = fs.realpathSync(target);
          const relative = path.relative(root, resolved);
          if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
            throw new Error('File must be inside the selected project.');
          }

          const stat = fs.statSync(resolved);
          if (!stat.isFile() || stat.size > 1024 * 1024) {
            throw new Error('Only regular files up to 1 MB are supported.');
          }

          const originalContent = fs.readFileSync(resolved, 'utf8');
          if (originalContent.includes(String.fromCharCode(0))) throw new Error('Binary files are not supported.');

          if (route === '/api/smart-fix/read-file') {
            return send(res, 200, {
              path: relative.split(path.sep).join('/'),
              content: originalContent,
              readOnly: true
            });
          }

          // Pro entitlement check: protects AI code generation on the server.
          if (route === '/api/smart-fix/ai-generate') {
            if (!dbPool) {
              return send(res, 503, {
                success: false,
                error: 'Subscription service is unavailable.'
              });
            }

            const accessUser = await auth.currentUser(dbPool, req);

            if (!accessUser) {
              return send(res, 401, {
                success: false,
                code: 'LOGIN_REQUIRED',
                error: 'Please log in to use Pro AI generation.'
              });
            }

            const accessResult = await dbPool.query(
              `SELECT plan, status, starts_at, expires_at
               FROM subscriptions
               WHERE user_id = $1 AND plan = 'pro' AND status = 'active'
               ORDER BY expires_at DESC, id DESC`,
              [accessUser.id]
            );

            const hasActivePro = Boolean(findActiveProSubscription(accessResult.rows));

            if (!hasActivePro) {
              return send(res, 403, {
                success: false,
                code: 'PRO_REQUIRED',
                error: 'Active DevMate Pro subscription required for AI code generation.'
              });
            }
          }

          if (typeof body.diagnosis !== 'string' || !body.diagnosis.trim() || body.diagnosis.length > 20000) {
            return send(res, 400, { error: 'Provide a diagnosis of up to 20000 characters.' });
          }


          const model = process.env.OLLAMA_MODEL || 'qwen2.5-coder:3b';

          const prompt = [
            'You are DevMate, a careful software repair assistant.',
            'Return ONLY valid JSON. No Markdown and no explanation.',
            'Required JSON format:',
            '{"patches":[{"find":"EXACT ORIGINAL TEXT","replace":"CORRECTED TEXT"}]}',
            'Generate targeted patches, NEVER rewrite the complete file.',
            'Each find string must match exactly once in the original file.',
            'Keep patches small and preserve unrelated code.',
            'Do not add secrets, telemetry, external network calls or destructive operations.',
            'If no genuine fix is needed, return {"patches":[]}.',
            '',
            'DIAGNOSIS:',
            body.diagnosis,
            '',
            'FILE PATH:',
            body.path,
            '',
            'ORIGINAL FILE:',
            originalContent
          ].join('\n');

          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 120000);

          try {
            const aiResponse = await fetch('http://127.0.0.1:11434/api/generate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                model,
                prompt,
                format: 'json',
                stream: false,
                options: {
                  temperature: 0,
                  num_ctx: 8192,
                  num_predict: 1200
                }
              }),
              signal: controller.signal
            });

            const result = await aiResponse.json().catch(() => ({}));

            if (!aiResponse.ok) {
              return send(res, 502, {
                error: result.error || 'Ollama request failed.'
              });
            }

            if (typeof result.response !== 'string' || !result.response.trim()) {
              return send(res, 502, {
                error: 'Ollama returned an empty patch.'
              });
            }

            let patchData;

            try {
              let raw = result.response.trim();
              const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
              if (fenced) raw = fenced[1].trim();
              patchData = JSON.parse(raw);
            } catch (error) {
              return send(res, 422, {
                error: 'AI returned invalid patch JSON. No file was changed.'
              });
            }

            if (
              !patchData ||
              !Array.isArray(patchData.patches) ||
              patchData.patches.length > 10
            ) {
              return send(res, 422, {
                error: 'AI patch format is invalid. No file was changed.'
              });
            }

            if (patchData.patches.length === 0) {
              return send(res, 422, {
                error: 'No genuine code fix was identified. No file was changed.'
              });
            }

            let proposedContent = originalContent;

            for (const patch of patchData.patches) {
              if (
                !patch ||
                typeof patch.find !== 'string' ||
                !patch.find.length ||
                typeof patch.replace !== 'string'
              ) {
                return send(res, 422, {
                  error: 'Invalid patch entry. No file was changed.'
                });
              }

              const first = proposedContent.indexOf(patch.find);

              if (
                first === -1 ||
                proposedContent.indexOf(patch.find, first + 1) !== -1
              ) {
                return send(res, 422, {
                  error: 'Patch text must match exactly once: ' + body.path
                });
              }

              proposedContent =
                proposedContent.slice(0, first) +
                patch.replace +
                proposedContent.slice(first + patch.find.length);
            }

            const fileExtension = path.extname(body.path).toLowerCase();

            if (['.js', '.cjs', '.mjs'].includes(fileExtension)) {
              try {
                new (require('vm').Script)(proposedContent, {
                  filename: body.path
                });
                checkUndefinedIdentifiers(proposedContent, body.path);
              } catch (error) {
                return send(res, 422, {
                  error: 'Patched JavaScript is invalid. No file was changed.',
                  details: error.message
                });
              }
            } else if (fileExtension === '.json') {
              try {
                JSON.parse(proposedContent);
              } catch (error) {
                return send(res, 422, {
                  error: 'Patched JSON is invalid. No file was changed.',
                  details: error.message
                });
              }
            }

            return send(res, 200, {
              path: relative.split(path.sep).join('/'),
              model,
              originalContent,
              proposedContent,
              requiresApproval: true,
              message: 'Targeted patch validated. No project file was changed.'
            });

          } catch (error) {
            return send(res, 502, {
              error: error.name === 'AbortError'
                ? 'AI patch generation timed out after 120 seconds.'
                : 'Cannot connect to local Ollama: ' + error.message
            });
          } finally {
            clearTimeout(timeout);
          }


        }

        return send(res, 404, { error: 'Smart Fix route not found.' });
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

async function initializeDatabase() {
  if (!dbPool) {
    if (process.env.NODE_ENV === 'production' || process.env.RENDER === 'true') {
      throw new Error('DATABASE_URL is required in production; refusing to start without PostgreSQL.');
    }
    console.log('PostgreSQL DATABASE_URL is not configured; starting without database.');
    return;
  }

  await dbPool.query('SELECT 1');
  console.log('PostgreSQL connection verified.');

  const schema = fs.readFileSync(
    path.join(__dirname, 'database', 'schema.sql'),
    'utf8'
  );
  await dbPool.query(schema);
  console.log('PostgreSQL database schema initialized.');

  const adminEmail = (process.env.ADMIN_EMAIL || '').trim();
  if (adminEmail) {
    // Never grant administrator privileges to an unverified account.
    // This prevents an unverified registration matching ADMIN_EMAIL from
    // becoming an administrator during a later application restart.
    const promoted = await dbPool.query(
      "UPDATE users SET role='admin' WHERE lower(email)=lower($1) AND email_verified = TRUE",
      [adminEmail]
    );
    console.log('Verified admin account provisioning checked:', promoted.rowCount, 'verified matching account(s).');
  } else {
    console.log('ADMIN_EMAIL not configured; no admin account promoted.');
  }
}

let rateLimitCleanupTimer = null;

async function startServer() {
  try {
    await initializeDatabase();
    if (dbPool) {
      const cleanupRateLimits = () => {
        cleanupRateLimitCounters(dbPool).catch(error => {
          console.error('Rate-limit counter cleanup failed:', error.message);
        });
      };
      cleanupRateLimits();
      rateLimitCleanupTimer = setInterval(cleanupRateLimits, 6 * 60 * 60 * 1000);
      rateLimitCleanupTimer.unref?.();
    }
  } catch (error) {
    console.error(
      'PostgreSQL initialization failed; server will not start:',
      error && error.message ? error.message : 'Unknown database initialization error.'
    );
    if (dbPool) {
      await dbPool.end().catch(() => {});
    }
    process.exitCode = 1;
    return;
  }

  if (dbPool) {
    stopPaymentEmailWorker = startEmailWorker(dbPool, {
      apiKey: process.env.RESEND_API_KEY,
      from: process.env.EMAIL_FROM
    });
  }

  server.listen(PORT, process.env.HOST || '0.0.0.0', () => {
    console.log('DevMate access key loaded securely.');
    console.log('Dashboard API authentication is enabled.');
    console.log(`DevMate v${VERSION} running on port ${PORT}`);
  });
}

startServer();


let shutdownStarted = false;
async function shutdown(signal) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  console.log('DevMate shutdown requested:', signal);
  server.close(async () => {
    try {
      if (rateLimitCleanupTimer) clearInterval(rateLimitCleanupTimer);
      await stopPaymentEmailWorker();
      if (dbPool) await dbPool.end();
      process.exitCode = 0;
    } catch (error) {
      console.error('DevMate shutdown failed:', error.message);
      process.exitCode = 1;
    }
  });
  setTimeout(() => {
    console.error('Graceful shutdown timed out.');
    process.exit(1);
  }, 30000).unref();
}
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
