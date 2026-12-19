

'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const VERSION = '0.4.0';
const args = process.argv.slice(2);
const command = args[0];

function runNpm(npmArgs) {
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', npmArgs, {
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  if (result.error) {
    console.error(`Could not start npm: ${result.error.message}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.status === null ? 1 : result.status;
}

function help() {
  console.log(`
Siddhi DevTools v${VERSION}
Commands:
  siddhi help
  siddhi version
  siddhi env
  siddhi environment
  siddhi init <project-name>
  siddhi install <package>
  siddhi uninstall <package>
  siddhi list
  siddhi search <keyword>
  siddhi doctor [log-file]
  siddhi doctor --text <error>

Examples:
  siddhi env
  siddhi doctor npm-error.txt
  siddhi doctor --text "Error: Cannot find module 'express'"
  npm install express 2>&1 | siddhi doctor
`);
}

function environmentDoctor() {
  const npm = spawnSync('npm', ['--version'], {
    encoding: 'utf8',
    shell: process.platform === 'win32'
  });

  console.log(`\nSiddhi DevTools Environment Doctor v${VERSION}`);
  console.log(`Platform: ${process.platform}`);
  console.log(`Architecture: ${process.arch}`);
  console.log(`OS: ${require('os').release()}`);
  console.log(`Node.js: ${process.version}`);
  console.log(`npm: ${npm.status === 0 ? npm.stdout.trim() : 'Not available'}`);
  console.log(`Working directory: ${process.cwd()}`);

  const packageFile = path.join(process.cwd(), 'package.json');

  if (fs.existsSync(packageFile)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
      console.log('package.json: Valid');
      console.log(`Project: ${pkg.name || 'Unnamed'}`);
      console.log(`Version: ${pkg.version || 'Not specified'}`);
      console.log(`Dependencies: ${Object.keys(pkg.dependencies || {}).length}`);
      console.log(`Dev dependencies: ${Object.keys(pkg.devDependencies || {}).length}`);
      console.log(`Node requirement: ${(pkg.engines && pkg.engines.node) || 'Not specified'}`);
      console.log(`npm scripts: ${Object.keys(pkg.scripts || {}).join(', ') || 'None'}`);
    } catch (error) {
      console.log(`package.json: Invalid JSON - ${error.message}`);
    }
  } else {
    console.log('package.json: Not found');
  }

  console.log(`node_modules: ${fs.existsSync(path.join(process.cwd(), 'node_modules')) ? 'Present' : 'Not found'}`);

  const locks = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml']
    .filter(file => fs.existsSync(path.join(process.cwd(), file)));

  console.log(`Lock files: ${locks.join(', ') || 'None'}`);
  console.log('\nEnvironment scan complete. No files were changed.');
}

function diagnose(errorText) {
  const text = String(errorText || '').trim();

  if (!text) {
    return {
      title: 'No error text received',
      cause: 'The doctor needs an error message or log to inspect.',
      actions: ['Run the failing command again and save or copy its complete error output.'],
      confidence: 'low'
    };
  }

  const rules = [
    {
      test: /ERESOLVE|unable to resolve dependency tree|peer dep(endency)? conflict/i,
      title: 'npm dependency conflict (ERESOLVE)',
      cause: 'One or more packages require incompatible dependency or peer-dependency versions.',
      actions: [
        'Read the package names and required versions in the ERESOLVE report.',
        'Choose mutually compatible package versions, then run npm install again.',
        'Avoid using --force or --legacy-peer-deps as a first fix.'
      ]
    },
    {
      test: /MODULE_NOT_FOUND|Cannot find module|ERR_MODULE_NOT_FOUND/i,
      title: 'Module not found',
      cause: 'Node.js cannot resolve an imported module or the path named in the error.',
      actions: [
        'Check the exact module or file path in the error.',
        'If it is a package, verify it appears in package.json and install dependencies with npm install.',
        'If it is a local file, check spelling and relative import path.'
      ]
    },
    {
      test: /ENOENT|no such file or directory/i,
      title: 'File or directory not found (ENOENT)',
      cause: 'The command is looking for a file or folder that does not exist at the specified path.',
      actions: [
        'Check the path and current working directory.',
        'Confirm the expected file is present.',
        'Inspect the package name and project files mentioned in the log.'
      ]
    },
    {
      test: /EACCES|EPERM|permission denied|operation not permitted/i,
      title: 'Permission error',
      cause: 'The current account or process does not have permission to access a file or directory.',
      actions: [
        'Check permissions of the specific path in the error.',
        'Prefer fixing project-folder permissions or using a user-level Node installation.',
        'Avoid routinely running npm with administrator privileges.'
      ]
    },
    {
      test: /ETARGET|No matching version found|notarget/i,
      title: 'Requested package version does not exist (ETARGET)',
      cause: 'The requested package version may not be published, may be mistyped, or may not be available from the configured registry.',
      actions: [
        'Check the package name and requested version in package.json.',
        'Confirm the version exists in the configured package registry.',
        'If using a private registry, verify its configuration.'
      ]
    },
    {
      test: /Missing script:\s*["']?([^\s"']+)/i,
      title: 'npm script is missing',
      cause: 'The requested script name is not defined in package.json under scripts.',
      actions: [
        'Open package.json and inspect the scripts section.',
        'Run npm run to list defined scripts.',
        'Add the intended script only after confirming its command.'
      ]
    },
    {
      test: /SyntaxError|Unexpected token|Invalid or unexpected token/i,
      title: 'JavaScript syntax error',
      cause: 'Node.js could not parse a JavaScript file.',
      actions: [
        'Open the file and line reported in the stack trace.',
        'Check nearby brackets, quotes, commas, and syntax.',
        'Run the command again after correcting the syntax.'
      ]
    },
    {
      test: /ERR_OSSL_EVP_UNSUPPORTED|digital envelope routines::unsupported/i,
      title: 'Node/OpenSSL compatibility error',
      cause: 'A build tool or dependency may be incompatible with the current Node.js/OpenSSL version.',
      actions: [
        'Check Node.js and build tool versions.',
        'Prefer upgrading the affected build tool and dependencies.',
        'Avoid permanent legacy OpenSSL workarounds.'
      ]
    },
    {
      test: /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network timeout|network error/i,
      title: 'Network or registry connection error',
      cause: 'The process could not reliably reach the requested host or package registry.',
      actions: [
        'Check the registry URL and network connection.',
        'If using a proxy or private registry, verify its configuration.',
        'Retry after confirming the service is reachable.'
      ]
    }
  ];

  const match = rules.find(rule => rule.test.test(text));

  if (match) {
    return {
      ...match,
      confidence: 'medium',
      note: 'Pattern-based diagnosis: confirm the cause against the full log and project configuration.'
    };
  }

  const stackLine = text.split(/\r?\n/).find(line => /^\s*at\s/.test(line));

  return {
    title: 'Unclassified Node.js/npm error',
    cause: 'The current rule set did not find a reliable match.',
    actions: [
      'Read the first error message above the stack trace.',
      'Check the file path, line number, Node.js version, and command.',
      'Share the complete error log and package.json for a more specific diagnosis.'
    ],
    confidence: 'low',
    ...(stackLine ? { clue: `Stack trace clue: ${stackLine.trim()}` } : {})
  };
}

function printDiagnosis(result) {
  console.log(`\nSiddhi DevTools Doctor v${VERSION}`);
  console.log(`\nDIAGNOSIS: ${result.title}`);
  console.log(`LIKELY CAUSE: ${result.cause}`);
  console.log(`CONFIDENCE: ${result.confidence.toUpperCase()}`);

  if (result.note) console.log(`NOTE: ${result.note}`);
  if (result.clue) console.log(result.clue);

  console.log('\nSUGGESTED NEXT STEPS:');
  result.actions.forEach((action, index) => {
    console.log(`  ${index + 1}. ${action}`);
  });

  console.log('\nSafety: Doctor only analyzes text. It does not edit files or run suggested commands.');
}

function readDoctorInput(doctorArgs) {
  if (doctorArgs[0] === '--text') {
    printDiagnosis(diagnose(doctorArgs.slice(1).join(' ')));
    return;
  }

  if (doctorArgs[0] && doctorArgs[0] !== '-') {
    const file = path.resolve(doctorArgs[0]);

    try {
      printDiagnosis(diagnose(fs.readFileSync(file, 'utf8')));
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

switch (command) {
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

  case 'doctor':
    readDoctorInput(args.slice(1));
    break;

  case 'init': {
    const name = args[1];
    if (!name) {
      console.error('Usage: siddhi init <project-name>');
      process.exitCode = 1;
      break;
    }

    const dir = path.resolve(name);
    if (fs.existsSync(dir)) {
      console.error(`Folder already exists: ${dir}`);
      process.exitCode = 1;
      break;
    }

    fs.mkdirSync(dir, { recursive: true });

    const pkg = {
      name,
      version: '1.0.0',
      description: 'A project created with Siddhi DevTools',
      main: 'index.js',
      scripts: { start: 'node index.js' }
    };

    fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
    fs.writeFileSync(path.join(dir, 'index.js'), 'console.log("Welcome to your Siddhi project!");\n');

    console.log(`Created project: ${name}`);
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
