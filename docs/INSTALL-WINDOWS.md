# Windows setup guide

## What this package is
This is the DevMate source package with a Windows setup helper. It is not a signed EXE installer. It does not install a Windows service, add startup tasks, or require Administrator privileges.

## Requirements
- Windows 10 or Windows 11
- Node.js 20.19+, 22.13+, or 24+
- npm (included with the standard Node.js installer)

## Setup
1. Extract the complete customer ZIP to a new folder, for example C:\DevMate.
2. Open the extracted DevMate folder.
3. Double-click install-windows.cmd.
4. Wait for npm to install the locked dependencies.
5. Double-click start-devmate.cmd.
6. Open http://localhost:3000 if the browser does not open automatically.

Setup uses npm ci and installs dependencies in this DevMate folder only. It does not run as Administrator and does not modify other projects. The Windows launcher binds the local server to 127.0.0.1 so it is not exposed to other devices on your network. Hosted deployments retain their existing host binding.

## Local Agent project approval
The Local Agent requires one explicitly approved project folder each time it starts. When the Local Agent window opens, enter the full absolute path to the project folder you intend to inspect. Only that exact folder is authorized for this session; selecting a different folder requires restarting the Local Agent and approving it. If you start `node bin/agent.js` manually, set `DEVMATE_ALLOWED_PROJECT_ROOTS` to an absolute path first. The agent refuses to start when no valid project root is configured.

## Access key
On first start, DevMate creates .devmate-access-key in its own folder. Keep the key private. If the dashboard asks for it, open a second Command Prompt in the DevMate folder and run:

```cmd
type .devmate-access-key
```

Do not send the key to anyone or commit it to Git.

## Stop and restart
- Keep the server Command Prompt open while using DevMate.
- Press Ctrl+C in that window to stop it.
- Run start-devmate.cmd again to restart.

## Troubleshooting
- If Node.js or npm is not found, install or repair Node.js, reopen Command Prompt, then rerun setup.
- If port 3000 is already in use, stop the other local service or set PORT to a free port before launching.
- If setup fails, read the npm error in the setup window. The helper does not clean or modify other project folders.

## Current limitation
This is a local source-package setup shortcut, not a compiled or digitally signed Windows installer. A signed installer requires separate packaging, Windows testing, code-signing arrangements and release approval.
