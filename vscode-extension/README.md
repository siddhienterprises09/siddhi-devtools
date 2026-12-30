# DevMate Error Doctor

DevMate Error Doctor adds a VS Code command that sends selected error text to the locally installed Siddhi DevTools CLI.

## Requirements

- Visual Studio Code 1.85 or later
- Node.js supported by Siddhi DevTools
- The Siddhi DevTools CLI installed and available on PATH:

```bash
npm install -g siddhi-devtools
siddhi version
```

Restart VS Code after installing the CLI if the command is not found.

## Use

1. Open a log or source file in VS Code.
2. Select an error excerpt (up to 20,000 characters).
3. Right-click and choose **DevMate: Diagnose Selected Error**.
4. View the diagnosis in **View → Output → DevMate Error Doctor**.

You can also run the command from the Command Palette.

## Privacy and safety

- Selected text is passed through standard input to the local `siddhi doctor` process.
- The extension does not call the hosted DevMate service or upload selected text.
- Never select passwords, API keys, access tokens, private keys, or confidential customer data.
- The extension uses a fixed command and does not insert selected text into shell command syntax.

## Development

Open this folder in VS Code and press F5 to launch an Extension Development Host. Run the command in that window to review the integration.

This is an early extension scaffold. It has not been published to the VS Code Marketplace. A generated VSIX is an installable preview build, not a signed or Marketplace-verified release.
