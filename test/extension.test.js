'use strict';

const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const Module = require('node:module');

async function main() {
  const originalLoad = Module._load;
  let handler;
  let editor = null;
  let spawned = null;
  const messages = [];
  const outputText = [];
  const output = {
    clear() {},
    append(value) { outputText.push(value); },
    appendLine(value) { outputText.push(value + '\n'); },
    show() {}
  };

  const vscode = {
    window: {
      get activeTextEditor() { return editor; },
      createOutputChannel() { return output; },
      showInformationMessage(message) { messages.push(message); },
      showWarningMessage(message) { messages.push(message); },
      showErrorMessage(message) { messages.push(message); }
    },
    commands: {
      registerCommand(name, callback) {
        assert.equal(name, 'devmate.diagnoseSelection');
        handler = callback;
        return { dispose() {} };
      }
    }
  };

  const fakeSpawn = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.end = value => { spawned.input = value; };
    child.kill = () => { child.killed = true; };
    spawned = { command, args, options, child, input: null };
    return child;
  };

  Module._load = function(request, parent, isMain) {
    if (request === 'vscode') return vscode;
    if (request === 'node:child_process') return { spawn: fakeSpawn };
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const extensionPath = require.resolve('../vscode-extension/extension');
    delete require.cache[extensionPath];
    const extension = require(extensionPath);
    const subscriptions = [];
    extension.activate({ subscriptions });

    editor = null;
    await handler();
    assert.match(messages.pop(), /Open a file/);

    editor = { selection: {}, document: { getText: () => '   ' } };
    await handler();
    assert.match(messages.pop(), /Select the error text/);
    assert.equal(spawned, null);

    editor = { selection: {}, document: { getText: () => 'x'.repeat(20001) } };
    await handler();
    assert.match(messages.pop(), /maximum 20,000/);
    assert.equal(spawned, null);

    const selected = 'Build failed: missing module';
    editor = { selection: {}, document: { getText: () => selected } };
    await handler();
    assert.ok(spawned, 'valid selection should start the CLI');
    if (process.platform === 'win32') {
      assert.match(spawned.command, /cmd\.exe$/i);
      assert.deepEqual(spawned.args, ['/d', '/s', '/c', 'siddhi doctor']);
    } else {
      assert.equal(spawned.command, 'siddhi');
      assert.deepEqual(spawned.args, ['doctor']);
    }
    assert.deepEqual(spawned.options.stdio, ['pipe', 'pipe', 'pipe']);
    assert.equal(spawned.input, selected);
    spawned.child.stdout.emit('data', Buffer.from('Diagnosis: check dependency'));
    spawned.child.emit('close', 0, null);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(outputText.join('').includes('Diagnosis: check dependency'));
    assert.match(messages.pop(), /diagnosis completed/i);

    // The safety cap applies to stdout and stderr together, not separately.
    await handler();
    const largeChunk = Buffer.alloc(600 * 1024, 0x61);
    spawned.child.stdout.emit('data', largeChunk);
    spawned.child.stderr.emit('data', largeChunk);
    assert.equal(spawned.child.killed, true);
    assert.match(outputText.join(''), /Combined CLI output exceeded the 1 MB safety limit/);
    assert.match(messages.pop(), /could not run/i);

    assert.equal(subscriptions.length, 2);
    console.log('VS Code extension command and input safety tests passed.');
  } finally {
    Module._load = originalLoad;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
