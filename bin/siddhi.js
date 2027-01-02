#!/usr/bin/env node

'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const VERSION = require('../package.json').version;
const args = process.argv.slice(2);
const command = args[0] === '--help' || args[0] === '-h' ? 'help' : args[0] === '--version' || args[0] === '-v' ? 'version' : args[0];

const npmCliCandidates = [
  process.env.npm_execpath,
  path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  path.resolve(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  path.resolve(path.dirname(process.execPath), '..', 'share', 'nodejs', 'npm', 'bin', 'npm-cli.js'),
  '/opt/homebrew/lib/node_modules/npm/bin/npm-cli.js',
  '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
  '/usr/lib/node_modules/npm/bin/npm-cli.js',
  '/usr/share/nodejs/npm/bin/npm-cli.js'
].filter(Boolean);

const npmCliPath = npmCliCandidates.find(candidate => {
  try {
    return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
});

function runNpmCli(npmArgs, options = {}) {
  if (npmCliPath) {
    return spawnSync(process.execPath, [npmCliPath, ...npmArgs], options);
  }

  // On POSIX, npm is an executable script and can be launched without a shell.
  // Windows installations normally provide npm-cli.js beside node.exe.
  if (process.platform !== 'win32') {
    return spawnSync('npm', npmArgs, options);
  }

  return {
    status: 1,
    stdout: '',
    stderr: 'npm CLI was not found. Reinstall Node.js with npm or repair the npm installation.'
  };
}

function runNpm(npmArgs, capture = false) {
  const result = runNpmCli(npmArgs, {
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit'
  });

  if (result.error) {
    console.error(`Could not start npm: ${result.error.message}`);
    process.exitCode = 1;
    return null;
  }

  if (capture) {
    if (result.status !== 0) {
      console.error(result.stderr || result.stdout || 'npm command failed.');
      process.exitCode = result.status || 1;
      return null;
    }
    return result.stdout;
  }

  process.exitCode = result.status === null ? 1 : result.status;
  return null;
}

function credentialPath() {
  return path.join(os.homedir(), '.siddhi-devtools', 'credentials.json');
}

function readCliToken() {
  const envToken = process.env.SIDDHI_API_TOKEN;
  if (envToken) return envToken;
  const file = credentialPath();
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof data.token === 'string' ? data.token : null;
  } catch {
    return null;
  }
}

function saveCliToken(token) {
  if (!/^sdv_[a-f0-9]{64}$/i.test(token)) {
    throw new Error('Invalid token format. A DevMate CLI token should begin with sdv_.');
  }
  const dir = path.dirname(credentialPath());
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(credentialPath(), JSON.stringify({ token }) + '\n', { mode: 0o600 });
  if (process.platform !== 'win32') fs.chmodSync(credentialPath(), 0o600);
  else {
    const identity = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    const icacls = spawnSync('icacls', [credentialPath(), '/inheritance:r', '/grant:r', `${identity}:(F)`], { encoding: 'utf8', windowsHide: true });
    if (icacls.status !== 0) throw new Error('Could not restrict CLI credential file permissions. Use SIDDHI_API_TOKEN instead.');
  }
}


function promptForToken() {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Run siddhi login in an interactive terminal so the token can be entered without echo.'));
  }
  return new Promise((resolve, reject) => {
    let value = '';
    const input = process.stdin;
    const wasRaw = input.isRaw;
    process.stdout.write('Paste DevMate CLI token (input hidden): ');
    input.setRawMode(true);
    input.resume();
    const onData = chunk => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003') {
          cleanup();
          process.stdout.write('\n');
          reject(new Error('Login cancelled.'));
          return;
        }
        if (char === '\r' || char === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(value.trim());
          return;
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1);
        } else if (char >= ' ' && char <= '~') {
          value += char;
        }
      }
    };
    function cleanup() {
      input.removeListener('data', onData);
      input.setRawMode(Boolean(wasRaw));
      input.pause();
    }
    input.on('data', onData);
  });
}

function validatedApiBase() {
  const configured = process.env.DEVMATE_API_URL || 'https://devmate-siddhi.onrender.com';
  let url;
  try { url = new URL(configured); }
  catch { throw new Error('DEVMATE_API_URL must be a valid absolute URL.'); }

  if (url.username || url.password || url.search || url.hash ||
      (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('DEVMATE_API_URL must contain only an origin (no credentials, path, query or fragment).');
  }

  const host = url.hostname.toLowerCase();
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const allowedHosts = new Set([
    'devmate-siddhi.onrender.com',
    ...(process.env.DEVMATE_API_ALLOWED_HOSTS || '')
      .split(',').map(value => value.trim().toLowerCase()).filter(Boolean)
  ]);

  if (url.protocol !== 'https:') {
    if (!(url.protocol === 'http:' && loopback &&
          process.env.DEVMATE_ALLOW_INSECURE_LOCAL_API === '1')) {
      throw new Error('DevMate CLI authentication requires HTTPS. HTTP is allowed only for explicitly enabled loopback development.');
    }
  } else if (!loopback && !allowedHosts.has(host)) {
    throw new Error('DEVMATE_API_URL host is not approved. Add an exact staging hostname to DEVMATE_API_ALLOWED_HOSTS if required.');
  }
  return url.origin;
}

async function cliAccount(action, token) {
  if (typeof token !== 'string' || !/^sdv_[a-f0-9]{64}$/i.test(token)) {
    throw new Error('Invalid DevMate CLI token format.');
  }
  const base = validatedApiBase();
  const headers = { Authorization: 'Bearer ' + token };
  const response = await fetch(base + (action === 'logout' ? '/api/cli/revoke' : '/api/cli/me'), {
    method: action === 'logout' ? 'POST' : 'GET',
    headers,
    redirect: 'error'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    throw new Error(data.error || 'DevMate authentication failed (HTTP ' + response.status + ').');
  }
  return data;
}

function help() {
  console.log(`
Siddhi DevTools v${VERSION}

Commands:
  siddhi help
  siddhi version
  siddhi env
  siddhi health
  siddhi doctor [log-file]
  siddhi doctor --text <error>
  siddhi login
  siddhi whoami
  siddhi logout
  siddhi init <project-name>
  siddhi create <name> [basic|express|professional]
  siddhi install <package>
  siddhi uninstall <package>
  siddhi list
  siddhi search <keyword>

Examples:
  siddhi health
  siddhi env
  siddhi doctor --text "Cannot find module express"
`);
}

function environmentDoctor() {
  const npm = runNpmCli(['--version'], {
    encoding: 'utf8'
  });

  console.log(`\nSiddhi DevTools Environment Doctor v${VERSION}`);
  console.log(`Platform: ${process.platform}`);
  console.log(`Architecture: ${process.arch}`);
  console.log(`OS: ${os.release()}`);
  console.log(`Node.js: ${process.version}`);
  console.log(`npm: ${npm.status === 0 ? npm.stdout.trim() : 'Not available'}`);
  console.log(`Working directory: ${process.cwd()}`);

  const packageFile = path.join(process.cwd(), 'package.json');

  if (!fs.existsSync(packageFile)) {
    console.log('package.json: Not found');
    return;
  }

  try {
    const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    console.log('package.json: Valid');
    console.log(`Project: ${pkg.name || 'Unnamed'}`);
    console.log(`Version: ${pkg.version || 'Not specified'}`);
    console.log(`Dependencies: ${Object.keys(pkg.dependencies || {}).length}`);
    console.log(`Dev dependencies: ${Object.keys(pkg.devDependencies || {}).length}`);
    console.log(`npm scripts: ${Object.keys(pkg.scripts || {}).join(', ') || 'None'}`);
  } catch (error) {
    console.log(`package.json: Invalid JSON - ${error.message}`);
  }

  console.log('\nEnvironment scan complete. No files were changed.');
}

function projectHealth() {
  console.log(`\nSiddhi DevTools Project Health Doctor v${VERSION}`);
  console.log('-----------------------------------------------');

  const packageFile = path.join(process.cwd(), 'package.json');

  if (!fs.existsSync(packageFile)) {
    console.log('FAIL: package.json not found.');
    console.log('Run this command inside a Node.js project folder.');
    return;
  }

  let pkg;

  try {
    pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    console.log('PASS: package.json is valid JSON.');
  } catch (error) {
    console.log(`FAIL: Invalid package.json: ${error.message}`);
    return;
  }

  if (pkg.name) {
    console.log(`PASS: Project name: ${pkg.name}`);
  } else {
    console.log('WARNING: Project name is missing.');
  }

  if (pkg.version) {
    console.log(`PASS: Project version: ${pkg.version}`);
  } else {
    console.log('WARNING: Project version is missing.');
  }

  const dependencies = pkg.dependencies || {};
  const devDependencies = pkg.devDependencies || {};
  const allDependencies = { ...dependencies, ...devDependencies };

  console.log(`\nDependencies declared: ${Object.keys(dependencies).length}`);
  console.log(`Dev dependencies declared: ${Object.keys(devDependencies).length}`);

  const nodeModules = path.join(process.cwd(), 'node_modules');

  if (Object.keys(allDependencies).length === 0) {
    console.log('INFO: No dependencies declared.');
  } else if (!fs.existsSync(nodeModules)) {
    console.log('WARNING: node_modules folder is missing.');
    console.log('Suggested action: Run npm install after reviewing package.json.');
  } else {
    console.log('PASS: node_modules folder exists.');
  }

  const scripts = pkg.scripts || {};
  const scriptNames = Object.keys(scripts);

  console.log('\nScripts:');

  if (scriptNames.length === 0) {
    console.log('WARNING: No npm scripts are defined.');
  } else {
    scriptNames.forEach(name => {
      console.log(`  PASS: ${name} -> ${scripts[name]}`);
    });
  }

  if (scriptNames.includes('start')) {
    console.log('PASS: Start script exists.');
  } else {
    console.log('INFO: No start script defined.');
  }

  const lockFiles = [
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml'
  ];

  const foundLocks = lockFiles.filter(file =>
    fs.existsSync(path.join(process.cwd(), file))
  );

  if (foundLocks.length) {
    console.log(`\nPASS: Lock file found: ${foundLocks.join(', ')}`);
  } else {
    console.log('\nWARNING: No dependency lock file found.');
  }

  if (fs.existsSync(path.join(process.cwd(), '.git'))) {
    console.log('PASS: Git repository detected.');
  } else {
    console.log('INFO: Git repository not detected.');
  }

  console.log('\nChecking installed dependency consistency...');

  const result = runNpmCli(
    ['ls', '--depth=0', '--json'],
    { encoding: 'utf8' }
  );

  if (result.stdout) {
    try {
      const installed = JSON.parse(result.stdout);
      const problems = installed.problems || [];

      if (problems.length) {
        console.log('WARNING: npm reports dependency problems:');
        problems.forEach(problem => console.log(`  - ${problem}`));
      } else {
        console.log('PASS: npm reports no top-level dependency problems.');
      }
    } catch {
      console.log('INFO: Could not parse npm dependency report.');
    }
  } else {
    console.log('INFO: Dependency report unavailable.');
  }

  console.log('\n-----------------------------------------------');
  console.log('Project health scan completed.');
  console.log('Safety: Read-only checks. No project files changed.');
}

function diagnose(errorText) {
  const text = String(errorText || '').trim();

  if (!text) {
    return {
      title: 'No error text received',
      cause: 'The doctor needs an error message or log to inspect.',
      actions: ['Run the failing command again and save its complete error output.'],
      confidence: 'low'
    };
  }

  const rules = [
    {
      test: /ERESOLVE|unable to resolve dependency tree|peer dep(endency)? conflict/i,
      title: 'npm dependency conflict (ERESOLVE)',
      cause: 'Packages require incompatible dependency versions.',
      actions: [
        'Inspect package names and required versions in the ERESOLVE report.',
        'Choose compatible package versions.',
        'Avoid --force as a first fix.'
      ]
    },
    {
      test: /MODULE_NOT_FOUND|Cannot find module|ERR_MODULE_NOT_FOUND/i,
      title: 'Module not found',
      cause: 'Node.js cannot resolve an imported module or file path.',
      actions: [
        'Check the module name and import path.',
        'Verify the package is declared in package.json.',
        'Check local file spelling and relative paths.'
      ]
    },
    {
      test: /ENOENT|no such file or directory/i,
      title: 'File or directory not found',
      cause: 'A required file or directory does not exist at the specified path.',
      actions: [
        'Check the current working directory.',
        'Verify the file path and filename.',
        'Inspect the command that produced the error.'
      ]
    },
    {
      test: /EACCES|EPERM|permission denied|operation not permitted/i,
      title: 'Permission error',
      cause: 'The process does not have permission to access a file or directory.',
      actions: [
        'Check permissions on the reported path.',
        'Prefer correcting project-folder permissions.',
        'Avoid routinely running scripts as administrator.'
      ]
    },
    {
      test: /ETARGET|No matching version found|notarget/i,
      title: 'Package version not found',
      cause: 'The requested package version may not exist in the configured registry.',
      actions: [
        'Check package name and version.',
        'Confirm the version exists in the registry.',
        'Check private registry configuration if applicable.'
      ]
    },
    {
      test: /Missing script:\s*["']?([^\s"']+)/i,
      title: 'npm script is missing',
      cause: 'The requested script is not defined in package.json.',
      actions: [
        'Inspect the scripts section in package.json.',
        'Run npm run to list available scripts.',
        'Define the intended script after checking its command.'
      ]
    },
    {
      test: /SyntaxError|Unexpected token|Invalid or unexpected token/i,
      title: 'JavaScript syntax error',
      cause: 'Node.js could not parse a JavaScript file.',
      actions: [
        'Open the file and line mentioned in the error.',
        'Check brackets, quotes, commas and syntax.',
        'Run the command again after correction.'
      ]
    },
    {
      test: /ERR_OSSL_EVP_UNSUPPORTED|digital envelope routines::unsupported/i,
      title: 'Node/OpenSSL compatibility error',
      cause: 'A build tool may be incompatible with the current Node.js/OpenSSL version.',
      actions: [
        'Check Node.js and build tool versions.',
        'Prefer upgrading affected dependencies.',
        'Avoid permanent legacy workarounds.'
      ]
    },
    {
      test: /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network timeout|network error/i,
      title: 'Network or registry connection error',
      cause: 'The process could not reach the requested host or package registry.',
      actions: [
        'Check network connectivity and registry URL.',
        'Verify proxy or private registry settings.',
        'Retry after confirming service availability.'
      ]
    }
  ];

  const match = rules.find(rule => rule.test.test(text));

  if (match) {
    return {
      ...match,
      confidence: 'medium',
      note: 'Pattern-based diagnosis. Confirm against the complete log.'
    };
  }

  return {
    title: 'Unclassified Node.js/npm error',
    cause: 'The current rules did not find a reliable match.',
    actions: [
      'Read the first error message above the stack trace.',
      'Check the file path, Node.js version and command.',
      'Share the complete log for deeper diagnosis.'
    ],
    confidence: 'low'
  };
}

function printDiagnosis(result) {
  console.log(`\nSiddhi DevTools Doctor v${VERSION}`);
  console.log(`\nDIAGNOSIS: ${result.title}`);
  console.log(`LIKELY CAUSE: ${result.cause}`);
  console.log(`CONFIDENCE: ${result.confidence.toUpperCase()}`);

  if (result.note) console.log(`NOTE: ${result.note}`);

  console.log('\nSUGGESTED NEXT STEPS:');
  result.actions.forEach((action, index) => {
    console.log(`  ${index + 1}. ${action}`);
  });

  console.log('\nSafety: Doctor analyzes text only. It does not automatically repair files.');
}

function readDoctorInput(doctorArgs) {
  if (doctorArgs[0] === '--help' || doctorArgs[0] === '-h') {
    console.log('Usage: siddhi doctor [log-file] OR siddhi doctor --text <error>');
    console.log('Example: siddhi doctor --text Cannot find module express');
    return;
  }
  if (doctorArgs[0] === '--text') {
    printDiagnosis(diagnose(doctorArgs.slice(1).join(' ')));
    return;
  }

  if (doctorArgs[0] && doctorArgs[0] !== '-') {
    try {
      printDiagnosis(diagnose(fs.readFileSync(path.resolve(doctorArgs[0]), 'utf8')));
    } catch (error) {
      console.error(`Could not read log file: ${error.message}`);
      process.exitCode = 1;
    }
    return;
  }

  if (!process.stdin.isTTY) {
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { input += chunk; });
    process.stdin.on('end', () => printDiagnosis(diagnose(input)));
    return;
  }

  console.error('Usage: siddhi doctor [log-file] OR siddhi doctor --text <error>');
  process.exitCode = 1;
}

;(async () => {
 switch (command) {
  case 'login': {
    if (args[1]) {
      console.error('For security, do not pass tokens as command-line arguments (they may be saved in shell history).');
      console.error('Run siddhi login and paste the token at the hidden prompt.');
      process.exitCode = 1;
      break;
    }
    try {
      const token = await promptForToken();
      const account = await cliAccount('whoami', token);
      saveCliToken(token);
      console.log('Signed in as ' + account.user.email + ' (' + account.subscription.plan.toUpperCase() + ').');
      console.log('CLI token saved in your user profile.');
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    break;
  }

  case 'whoami': {
    const token = readCliToken();
    if (!token) {
      console.error('Not signed in. Run: siddhi login');
      process.exitCode = 1;
      break;
    }
    try {
      const account = await cliAccount('whoami', token);
      console.log('Signed in as ' + account.user.email);
      console.log('Plan: ' + account.subscription.plan.toUpperCase());
      console.log('Pro active: ' + (account.subscription.isPro ? 'Yes' : 'No'));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    break;
  }

  case 'logout': {
    const token = readCliToken();
    if (token) {
      try {
        await cliAccount('logout', token);
        console.log('CLI token revoked on the server.');
      } catch (error) {
        console.error('Server revocation could not be confirmed: ' + error.message);
        console.error('Local credentials were kept so you can retry revocation.');
        process.exitCode = 1;
        break;
      }
    }
    try { fs.unlinkSync(credentialPath()); } catch {}
    console.log('Local CLI credentials removed.');
    break;
  }



  case 'help':
  case undefined:
    help();
    break;

  case 'version':
    console.log(`Siddhi DevTools v${VERSION}`);
    break;

  case 'env':
  case 'environment':
    environmentDoctor();
    break;

  case 'health':
    projectHealth();
    break;

  case 'doctor':
    readDoctorInput(args.slice(1));
    break;

  case 'create': {
    const name = args[1];
    const template = (args[2] || 'basic').toLowerCase();
    const templates = {
      basic: {
        'index.js': 'console.log("Welcome to your project!");\n',
        'README.md': '# ' + name + '\n\nBasic Node.js project.\n',
        '.gitignore': 'node_modules/\n.env\n.DS_Store\n'
      },
      express: {
        'index.js': 'const express = require("express");\nconst app = express();\napp.use(express.json());\napp.get("/", (req, res) => res.json({ message: "API running" }));\napp.listen(process.env.PORT || 3000);\n',
        'README.md': '# ' + name + '\n\nExpress API starter.\n',
        '.gitignore': 'node_modules/\n.env\n.DS_Store\n'
      },
      professional: {
        'index.js': 'require("dotenv").config();\nconst express = require("express");\nconst helmet = require("helmet");\nconst app = express();\napp.use(helmet());\napp.use(express.json());\napp.get("/api/health", (req, res) => res.json({ status: "ok" }));\napp.listen(process.env.PORT || 3000);\n',
        'README.md': '# ' + name + '\n\nProfessional Express API starter.\n',
        '.gitignore': 'node_modules/\n.env\n.DS_Store\n'
      }
    };

    if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name) || !templates[template]) {
      console.error('Usage: siddhi create <name> [basic|express|professional]');
      process.exitCode = 1;
      break;
    }

    const dir = path.resolve(name);
    if (fs.existsSync(dir)) {
      console.error('Folder already exists: ' + dir);
      process.exitCode = 1;
      break;
    }

    const pkg = {
      name: name.toLowerCase(),
      version: '1.0.0',
      private: true,
      main: 'index.js',
      scripts: { start: 'node index.js' },
      dependencies: template === 'express'
        ? { express: '^4.21.2' }
        : template === 'professional'
          ? { express: '^4.21.2', helmet: '^8.0.0', dotenv: '^16.4.7' }
          : undefined
    };

    fs.mkdirSync(dir);
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
      for (const [file, fileContent] of Object.entries(templates[template])) {
        fs.writeFileSync(path.join(dir, file), fileContent);
      }
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }

    console.log('Created ' + template + ' project: ' + name);
    console.log('Next step: cd ' + name + ' && npm install && npm start');
    break;
  }

  case 'init': {
    const name = args[1];

    if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name)) {
      console.error('Usage: siddhi init <project-name> (use 1-40 letters, numbers, hyphens or underscores)');
      process.exitCode = 1;
      break;
    }

    const dir = path.resolve(name);

    if (fs.existsSync(dir)) {
      console.error('Folder already exists: ' + dir);
      process.exitCode = 1;
      break;
    }

    fs.mkdirSync(dir);

    const pkg = {
      name,
      version: '1.0.0',
      description: 'A project created with Siddhi DevTools',
      main: 'index.js',
      scripts: { start: 'node index.js' }
    };

    const nl = String.fromCharCode(10);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + nl);
    fs.writeFileSync(path.join(dir, 'index.js'), 'console.log("Welcome to your Siddhi project!");' + nl);
    fs.writeFileSync(path.join(dir, 'README.md'), '# ' + name + nl + nl + 'Created with Siddhi DevTools.' + nl + nl + '## Start' + nl + nl + 'npm start' + nl);
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/' + nl + '.env' + nl + '.DS_Store' + nl);

    console.log('Created project: ' + name);
    console.log('Files created: package.json, index.js, README.md, .gitignore');
    console.log('Next step: cd ' + name + ' && npm start');
    break;
  }

  case 'install':
    if (!args[1]) {
      console.error('Usage: siddhi install <package>');
      process.exitCode = 1;
    } else {
      runNpm(['install', ...args.slice(1)]);
    }
    break;

  case 'uninstall':
    if (!args[1]) {
      console.error('Usage: siddhi uninstall <package>');
      process.exitCode = 1;
    } else {
      runNpm(['uninstall', ...args.slice(1)]);
    }
    break;

  case 'list':
    runNpm(['list', '--depth=0']);
    break;

  case 'search':
    if (!args[1]) {
      console.error('Usage: siddhi search <keyword>');
      process.exitCode = 1;
    } else {
      runNpm(['search', ...args.slice(1)]);
    }
    break;

  default:
    console.error(`Unknown command: ${command}`);
    help();
    process.exitCode = 1;
 }
})();
