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

The Local Agent binds to `127.0.0.1` and requires an explicitly approved project folder before it starts.

1. Start DevMate with `start-devmate.cmd`.
2. At the prompt, enter the full absolute path of the one project folder you want the Local Agent to access, for example `C:\Users\You\Projects\my-app`.
3. The launcher passes this value as `DEVMATE_ALLOWED_PROJECT_ROOTS` to the Local Agent.
4. If the path is blank, invalid, missing, or not a directory, the Local Agent refuses to start. The DevMate dashboard itself can still run.
5. To approve a different project folder, stop the Local Agent window and restart the launcher; approve the new exact folder when prompted.

If you start `node bin/agent.js` manually, set `DEVMATE_ALLOWED_PROJECT_ROOTS` in that same Command Prompt before launching it. On Windows this variable uses semicolon-separated absolute paths; the standard launcher prompts for one folder. The agent canonicalizes the selected folder and rejects paths that do not exactly match an approved root.

Approval is local to the computer and is not sent as a list of allowed folders to the hosted service. Do not approve a folder containing files you do not want DevMate to inspect. The agent's scanner is limited to supported project metadata and Smart Fix still requires explicit preview/approval steps.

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
