# Siddhi DevTools — DevMate

**Build better. Fix smarter.**

DevMate is a developer assistance platform by **Siddhi Enterprises**. It combines command-line utilities and a browser-based workspace to help developers understand errors, inspect projects, and review proposed fixes.

## Quick Links
- **Website:** https://devmate-siddhi.onrender.com/
- **DevMate Workspace:** https://devmate-siddhi.onrender.com/index.html
- **GitHub Repository:** https://github.com/siddhienterprises09/siddhi-devtools
- **npm Package:** https://www.npmjs.com/package/siddhi-devtools

## Features
### Build & Error Doctor
Analyze build, dependency, and runtime error messages. Get explanations and practical troubleshooting suggestions.

### Project Health Scanner
Upload a ZIP project for static inspection and review potential project issues. Uploaded project code is not executed by the scanner.

### Local Project Diagnosis
Select a local project folder and inspect project information and potential issues.

### Reviewed Smart Fix
1. Diagnose the issue.
2. Preview the proposed change.
3. Review and approve the preview.
4. Apply and verify the approved change.
5. Roll back where supported if needed.

**You remain in control of changes to your project.**

## Windows setup
For the customer source ZIP, extract the complete folder and double-click install-windows.cmd. After setup completes, double-click start-devmate.cmd to open the local dashboard at http://localhost:3000.

This is a local setup helper, not a signed Windows EXE installer. It installs dependencies only in the extracted DevMate folder, does not require Administrator rights, and binds the local dashboard to 127.0.0.1. See [the full Windows setup guide](docs/INSTALL-WINDOWS.md).

## Siddhi DevTools CLI
Install the published package globally:
```bash
npm install -g siddhi-devtools
```
Verify installation:
```bash
siddhi version
siddhi help
```

### CLI Commands
| Command | Description |
|---|---|
| siddhi help | Show available commands |
| siddhi version | Show installed version |
| siddhi env | Check Node.js environment |
| siddhi health | Check project health |
| siddhi doctor [log-file] | Diagnose an error log |
| siddhi doctor --text <error> | Diagnose supplied error text |
| siddhi init <project-name> | Create a basic Node.js starter project |
| siddhi create <name> [basic\|express\|professional] | Create a project from a selected starter template |
| siddhi install <package> | Install an npm package |
| siddhi uninstall <package> | Uninstall an npm package |
| siddhi list | List top-level packages |
| siddhi search <keyword> | Search the npm registry |

Example:
```bash
siddhi doctor --text "Cannot find module express"
siddhi create my-api express
```
The CLI Doctor provides pattern-based diagnostic suggestions. It does not automatically repair project files. Project creation stops if the target folder already exists.

## Run DevMate locally
Requirements: Node.js 20.19+, 22.13+, or 24+ and npm.

```bash
git clone https://github.com/siddhienterprises09/siddhi-devtools.git
cd siddhi-devtools
npm ci
npm start
```
Open http://localhost:3000.

The server creates a local access key in .devmate-access-key on first launch. Keep this file private. On Windows, run type .devmate-access-key in a second Command Prompt. On macOS or Linux, run cat .devmate-access-key. Paste the key into the dashboard prompt. Do not share or commit it.

## Hosted Render configuration
For a hosted Render deployment, set **DEVMATE_ACCESS_KEY** in the Render service's Environment settings. Use a newly generated 64-character hexadecimal secret (32 random bytes); keep it private and do not commit it to Git. The server can create a local key file when this variable is absent, but hosted filesystems may be ephemeral, so a generated file is not a reliable persistent hosted credential.

To generate a value locally with Node.js:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
Copy the generated value directly into the Render environment variable. Do not paste it into public issues, logs, screenshots, or chat messages.

**DATABASE_URL is required for every production/Render deployment.** The server deliberately refuses to start in production without PostgreSQL, and the health endpoint returns HTTP 503 if the configured database becomes unreachable. Configure it as a protected Render environment variable using a managed PostgreSQL instance with TLS verification. **DEVMATE_ACCESS_KEY is also required**; generate a new 64-character hexadecimal value as described above.

**ADMIN_EMAIL** is optional and automatically grants the admin role to an existing account whose email matches that value; set it only when you deliberately want that account to have administrator access. Email verification requires SMTP configuration: **SMTP_HOST**, **SMTP_PORT**, **SMTP_USER**, **SMTP_PASS**, **SMTP_FROM**, and optionally **SMTP_SECURE** and **APP_BASE_URL**. Without SMTP configuration, registration does not require email verification. Do not put database credentials, SMTP credentials, access keys or admin account details in source files.

Changing Render environment variables or deploying the service is an operational action and is not performed by these documentation instructions.

## Database backup and restore

See [Database Backup and Restore Runbook](docs/DATABASE-BACKUP-RESTORE.md) before changing a production database, applying a recovery, or switching database providers. The runbook requires a verified backup and a restore rehearsal against a separate, isolated database; it does not authorize destructive changes to the live database.

## Safety & privacy
- ZIP scanning performs static inspection; it does not execute uploaded project code.
- Review diagnostic suggestions before acting on them.
- Preview proposed changes before approval.
- Applying changes requires an explicit approval step.
- Rollback is available where supported by the application.
- Never share passwords, API keys, access tokens, or confidential source code unnecessarily.

## Security and contribution
- [Security policy](SECURITY.md)
- [Contribution guide](CONTRIBUTING.md)
- [Product roadmap and release gates](docs/PRODUCT-ROADMAP.md)
- [VS Code extension guide](docs/VS-CODE-EXTENSION.md)

## VS Code extension (initial source scaffold)
An initial local-only VS Code extension is available in vscode-extension/. It invokes the locally installed siddhi CLI for selected error text. It is not yet packaged or published to the Visual Studio Marketplace. See [the extension guide](docs/VS-CODE-EXTENSION.md).

## CI and code security
GitHub Actions workflow definitions are included for Node.js CI, dependency auditing and CodeQL analysis. Check the Actions tab for run results on the branch.

## Development
```bash
npm ci
npm test
npm start
```

## Product roadmap
Planned areas include better diagnostic explanations, improved onboarding, expanded project analysis, additional developer productivity features, and a DevMate Pro hosted subscription offering.

## DevMate Pro
**Coming Soon**
Paid hosted features and subscription pricing have not yet been announced.

## Support & repository
- Website: https://devmate-siddhi.onrender.com/
- GitHub: https://github.com/siddhienterprises09/siddhi-devtools
- npm: https://www.npmjs.com/package/siddhi-devtools

## License
MIT License. See LICENSE for details.
Copyright (c) 2026 Siddhi Enterprises.
