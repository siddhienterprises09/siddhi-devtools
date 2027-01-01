# DevMate VS Code Extension

## Current scope

The initial extension adds a context-menu command that sends selected error text to the locally installed `siddhi` CLI and displays the result in a VS Code output channel.

It does not connect to the hosted DevMate service and does not upload selected text.

## Local setup

1. Install a supported Node.js version.
2. Install the Siddhi DevTools CLI:

   ```bash
   npm install -g siddhi-devtools
   siddhi version
   ```

3. Open this repository's `vscode-extension` folder as an extension project.
4. Use VS Code's Extension Development Host to load and review the extension.
5. Open a log, select a relevant error excerpt (maximum 20,000 characters), then run **DevMate: Diagnose Selected Error** from the editor context menu.
6. Read the result in **View → Output → DevMate Error Doctor**.

The extension sends selected text through standard input to the local CLI. On Windows it uses the fixed `siddhi doctor` command through the Windows command processor to support npm's global `.cmd` shims; selected text is not interpolated into shell command syntax. On macOS and Linux it starts the CLI directly. Restart VS Code if the CLI was installed while VS Code was already open.

## Important limitations

- The extension is an initial source scaffold, not a published Marketplace product.
- The CLI must be installed and available on PATH.
- Diagnosis is limited to selected text up to 20,000 characters.
- Marketplace publisher ownership, packaging, operating-system validation and submission review are still required.
- Never select or send passwords, access tokens, private keys or confidential customer data.
