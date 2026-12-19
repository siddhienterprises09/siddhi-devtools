
'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const port = 3217;
const base = `http://127.0.0.1:${port}`;

const server = spawn(process.execPath, ['server.js'], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(port) },
  stdio: 'ignore'
});

async function waitForServer() {
  for (let i = 0; i < 30; i++) {
    if (server.exitCode !== null) {
      throw new Error('Server exited before starting.');
    }

    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {}

    await new Promise(resolve => setTimeout(resolve, 300));
  }

  throw new Error('Server did not start within the expected time.');
}

async function diagnose(log) {
  const response = await fetch(`${base}/api/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      log,
      environment: 'Auto Detect'
    })
  });

  return {
    status: response.status,
    data: await response.json()
  };
}

async function runTests() {
  try {
    await waitForServer();

    const health = await fetch(`${base}/api/health`);
    const healthData = await health.json();

    assert.equal(healthData.status, 'ok');
    assert.equal(healthData.version, '1.1.0');
    console.log('PASS: Health endpoint');

    const npm = await diagnose(
      'npm ERR! code ERESOLVE unable to resolve dependency tree'
    );
    assert.equal(npm.status, 200);
    assert.equal(npm.data.id, 'npm-eresolve');
    console.log('PASS: npm dependency conflict');

    const script = await diagnose(
      'npm ERR! missing script: start'
    );
    assert.equal(script.data.id, 'missing-script');
    console.log('PASS: Missing npm script');

    const moduleError = await diagnose(
      'Error: Cannot find module express'
    );
    assert.equal(moduleError.data.id, 'module-not-found');
    console.log('PASS: Missing module');

    const gradle = await diagnose(
      'Execution failed for task :app:compileDebugJavaWithJavac'
    );
    assert.equal(gradle.data.id, 'gradle');
    console.log('PASS: Gradle error');

    const git = await diagnose(
      'fatal: not a git repository'
    );
    assert.equal(git.data.id, 'git');
    console.log('PASS: Git error');

    const unknown = await diagnose(
      'An unfamiliar application problem occurred.'
    );
    assert.equal(unknown.data.id, 'unknown');
    assert.equal(unknown.data.confidence, 'Low');
    console.log('PASS: Unknown error fallback');

    const empty = await fetch(`${base}/api/diagnose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ log: '' })
    });

    assert.equal(empty.status, 400);
    console.log('PASS: Empty log validation');

    console.log('\nAll DevMate v1.1 backend tests passed.');
  } finally {
    server.kill();
  }
}

runTests().catch(error => {
  console.error('\nTEST FAILED:', error.message);
  process.exitCode = 1;
});
