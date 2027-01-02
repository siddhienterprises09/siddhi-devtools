'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const isAllowedPackageVersion = require('./package-version');

function writeOutput(name, value, outputFile = process.env.GITHUB_OUTPUT) {
  if (!outputFile) return;
  const text = String(value);
  let delimiter;
  do {
    delimiter = 'DEVMATE_' + crypto.randomBytes(16).toString('hex');
  } while (text.includes(delimiter));
  fs.appendFileSync(
    outputFile,
    name + '<<' + delimiter + '\n' + text + '\n' + delimiter + '\n',
    { encoding: 'utf8', mode: 0o600 }
  );
}

function readWorkspaceLogFile(workspace, logFile, maxBytes = 1024 * 1024) {
  const resolvedLog = path.resolve(workspace, logFile);
  const relative = path.relative(workspace, resolvedLog);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('log-file must point to a file inside GITHUB_WORKSPACE.');
  }

  const realWorkspace = fs.realpathSync(workspace);
  const realLog = fs.realpathSync(resolvedLog);
  const realRelative = path.relative(realWorkspace, realLog);
  if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new Error('log-file must resolve to a file inside GITHUB_WORKSPACE.');
  }

  // Open without following a final-component symlink, then validate and read
  // through the same descriptor to avoid a check-then-open path race.
  const noFollow = fs.constants.O_NOFOLLOW || 0;
  const fd = fs.openSync(realLog, fs.constants.O_RDONLY | noFollow);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('The requested log-file is not a regular file.');
    if (stat.size > maxBytes) throw new Error('The requested log-file exceeds the 1 MiB safety limit.');
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    return buffer.subarray(0, offset).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function fail(message) {
  console.error('DevMate Action: ' + message);
  process.exitCode = 1;
}

function main() {
  // GitHub Actions exposes input names with their declared hyphens preserved.
  // Accept underscore aliases as a compatibility fallback for local tests.
  const input = name => process.env['INPUT_' + name] || process.env['INPUT_' + name.replace(/-/g, '_')] || '';
  const errorText = input('ERROR-TEXT');
  const logFile = input('LOG-FILE');
  const version = input('PACKAGE-VERSION') || 'latest';

  if ((!errorText && !logFile) || (errorText && logFile)) {
    fail('Provide exactly one of error-text or log-file.');
    return;
  }

  if (!isAllowedPackageVersion(version)) {
    fail('package-version must be a valid npm version or a named dist-tag (letters, numbers, dot, underscore, hyphen).');
    return;
  }

  const workspace = process.env.GITHUB_WORKSPACE || process.cwd();
  const args = [
    'exec',
    '--yes',
    '--package=siddhi-devtools@' + version,
    '--',
    'siddhi',
    'doctor'
  ];

  if (errorText) {
    args.push('--text', errorText);
  } else {
    try {
      args.push('--text', readWorkspaceLogFile(workspace, logFile));
    } catch (error) {
      fail(error.message);
      return;
    }
  }

  const nodeDirectory = path.dirname(process.execPath);
  const npmCandidates = [
    path.join(nodeDirectory, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDirectory, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ];
  const npmCli = npmCandidates.find(candidate => fs.existsSync(candidate));

  if (!npmCli) {
    fail('Could not locate the npm CLI bundled with the runner Node.js installation.');
    return;
  }

  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true
  });

  if (result.error) {
    fail('Could not run npm: ' + result.error.message);
    return;
  }

  const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
  if (output) console.log(output);
  if (result.status !== 0) {
    fail('DevMate diagnosis command failed with exit code ' + String(result.status));
    return;
  }

  writeOutput('diagnosis', output || 'DevMate completed without diagnostic output.');
}

if (require.main === module) main();

module.exports = { main, writeOutput, readWorkspaceLogFile };
