# DevMate Error Doctor for Visual Studio Code

This starter extension adds DevMate: Diagnose Selected Error to the editor context menu. It sends the selected text to the locally installed siddhi CLI and displays the CLI diagnosis in the DevMate output channel.

## Requirements

- Visual Studio Code 1.85 or later.
- Node.js version supported by Siddhi DevTools.
- Siddhi DevTools CLI installed and available on PATH.

Install the CLI:

    npm install -g siddhi-devtools
    siddhi version

## Use

1. Open a build or runtime log in VS Code.
2. Select the relevant error text.
3. Open the editor context menu.
4. Choose DevMate: Diagnose Selected Error.
5. Read the result in View → Output → DevMate Error Doctor.

The extension uses the local CLI. It does not upload selected text to DevMate's hosted service.

## Package status

This is an initial source scaffold. It has not yet been packaged, published to the Visual Studio Marketplace, or validated across operating systems. Install and review it locally before marketplace submission.
