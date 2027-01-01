'use strict';

const vscode = require('vscode');
const { spawn } = require('node:child_process');

function activate(context) {
  const output = vscode.window.createOutputChannel('DevMate Error Doctor');

  const command = vscode.commands.registerCommand('devmate.diagnoseSelection', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showInformationMessage('Open a file and select an error message first.');
      return;
    }

    const selectedText = editor.document.getText(editor.selection).trim();
    if (!selectedText) {
      vscode.window.showInformationMessage('Select the error text you want DevMate to diagnose.');
      return;
    }

    if (selectedText.length > 20000) {
      vscode.window.showWarningMessage('Please select a smaller error excerpt (maximum 20,000 characters).');
      return;
    }

    output.clear();
    output.appendLine('DevMate Error Doctor');
    output.appendLine('--------------------');
    output.appendLine('Running the local Siddhi DevTools CLI. Selected text is sent through standard input to the local process only.');
    output.appendLine('');

    // Windows installs global npm commands as .cmd shims. Use cmd.exe only
    // for the fixed command; never interpolate selected text into shell syntax.
    const windows = process.platform === 'win32';
    const child = windows
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'siddhi doctor'], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        })
      : spawn('siddhi', ['doctor'], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const maxBuffer = 1024 * 1024;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (stdout) output.append(stdout);
      if (stderr) output.appendLine(stderr);

      if (error) {
        output.appendLine('');
        output.appendLine('Could not complete diagnosis: ' + error.message);
        if (error.code === 'ENOENT') {
          output.appendLine('Install the CLI first with: npm install -g siddhi-devtools');
          output.appendLine('Then confirm that the npm global command folder is on PATH and restart VS Code.');
        }
        vscode.window.showErrorMessage('DevMate CLI could not run. See the DevMate output panel.');
      } else {
        vscode.window.showInformationMessage('DevMate diagnosis completed. See the DevMate output panel.');
      }

      output.show(true);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      finish(new Error('Diagnosis timed out after 15 seconds.'));
    }, 15000);

    let outputBytes = 0;
    const collect = (current, chunk) => {
      const chunkBytes = Buffer.byteLength(chunk);
      if (outputBytes + chunkBytes > maxBuffer) {
        child.kill();
        finish(new Error('Combined CLI output exceeded the 1 MB safety limit.'));
        return current;
      }
      outputBytes += chunkBytes;
      return current + chunk.toString();
    };

    child.stdout.on('data', chunk => {
      stdout = collect(stdout, chunk, 'stdout');
    });
    child.stderr.on('data', chunk => {
      stderr = collect(stderr, chunk, 'stderr');
    });
    child.on('error', error => finish(error));
    child.on('close', (code, signal) => {
      if (settled || timedOut) return;
      if (code === 0) finish(null);
      else finish(new Error(signal ? 'CLI stopped: ' + signal : 'CLI exited with code ' + code + '.'));
    });

    child.stdin.on('error', error => {
      if (!settled) finish(error);
    });
    child.stdin.end(selectedText);
  });

  context.subscriptions.push(command, output);
}

function deactivate() {}

module.exports = { activate, deactivate };
