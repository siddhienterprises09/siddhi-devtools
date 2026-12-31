'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const PORT = 3218;
const BASE_URL = `http://127.0.0.1:${PORT}`;

async function run() {
  const child = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DATABASE_URL: 'postgres://devmate_test:invalid@127.0.0.1:1/devmate_test',
      DEVMATE_ACCESS_KEY: 'a'.repeat(64)
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });

  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Server did not exit after database initialization failure.'));
    }, 8000);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });

  assert.notEqual(exit.code, 0, 'Server must exit unsuccessfully when database initialization fails.');
  assert.match(output, /PostgreSQL initialization failed; server will not start:/);
  assert.doesNotMatch(output, /DevMate v[\d.]+ running on port/);

  let response;
  try {
    response = await fetch(`${BASE_URL}/api/health`);
  } catch (_) {
    response = null;
  }
  assert.equal(response, null, 'Health endpoint must not accept traffic after failed database initialization.');

  console.log('PASS: Server refuses startup when PostgreSQL initialization fails.');
}

run().catch(error => {
  console.error('STARTUP READINESS TEST FAILED:', error.message);
  process.exitCode = 1;
});
