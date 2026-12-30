'use strict';

const vscode = require('vscode');
const { execFile } = require('node:child_process');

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
    output.appendLine('Running the local Siddhi DevTools CLI. Selected text is passed to the local process only.');
    output.appendLine('');

    execFile('siddhi', ['doctor', '--text', selectedText], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8'
    }, (error, stdout, stderr) => {
      if (stdout) output.append(stdout);
      if (stderr) output.appendLine(stderr);

      if (error) {
        output.appendLine('');
        output.appendLine('Could not complete diagnosis: ' + error.message);
        if (error.code === 'ENOENT') {
          output.appendLine('Install the CLI first with: npm install -g siddhi-devtools');
        }
        vscode.window.showErrorMessage('DevMate CLI could not run. See the DevMate output panel.');
      } else {
        vscode.window.showInformationMessage('DevMate diagnosis completed. See the DevMate output panel.');
      }

      output.show(true);
    });
  });

  context.subscriptions.push(command, output);
}

function deactivate() {}

module.exports = { activate, deactivate };
