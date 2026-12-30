# DevMate Error Doctor for Visual Studio Code

This starter extension adds **DevMate: Diagnose Selected Error** to the editor context menu. It sends selected error text to the locally installed `siddhi` CLI and displays the CLI diagnosis in the DevMate output channel.

## Requirements

- Visual Studio Code 1.85 or later.
- Node.js version supported by Siddhi DevTools.
- Siddhi DevTools CLI installed and available on PATH.

Install the CLI:

    npm install -g siddhi-devtools
    siddhi version

If VS Code was already open during installation, restart it so the updated PATH is available.

## Use

1. Open a build or runtime log in VS Code.
2. Select the relevant error text (maximum 20,000 characters).
3. Open the editor context menu.
4. Choose **DevMate: Diagnose Selected Error**.
5. Read the result in **View → Output → DevMate Error Doctor**.

The extension passes the selected text to the local CLI through standard input. On Windows it invokes the fixed `siddhi doctor` command through the Windows command processor because npm global commands are commonly installed as `.cmd` shims; selected text is never inserted into shell command syntax. On macOS and Linux it starts `siddhi` directly. The extension does not upload selected text to DevMate's hosted service.

If the CLI cannot be found, confirm that the npm global command directory is on PATH and restart VS Code.

## Package status

This is an initial source scaffold. It has not yet been packaged, published to the Visual Studio Marketplace, or runtime-validated across operating systems. Review and validate it locally before marketplace submission.
