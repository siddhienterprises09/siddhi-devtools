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
Smart Fix is designed around a controlled workflow:

1. Diagnose the issue.
2. Preview the proposed change.
3. Review and approve the preview.
4. Apply and verify the approved change.
5. Roll back where supported if needed.

**You remain in control of changes to your project.**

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
| `siddhi help` | Show available commands |
| `siddhi version` | Show installed version |
| `siddhi env` | Check Node.js environment |
| `siddhi health` | Check project health |
| `siddhi doctor [log-file]` | Diagnose an error log |
| `siddhi doctor --text <error>` | Diagnose supplied error text |
| `siddhi init <project-name>` | Create a starter Node.js project |
| `siddhi install <package>` | Install an npm package |
| `siddhi uninstall <package>` | Uninstall an npm package |
| `siddhi list` | List top-level packages |
| `siddhi search <keyword>` | Search the npm registry |

Example:

```bash
siddhi doctor --text "Cannot find module express"
```

The CLI Doctor provides pattern-based diagnostic suggestions. It does not automatically repair project files.

## Run DevMate Locally

### Requirements

- Node.js `^20.19.0`, `^22.13.0`, or `>=24`
- npm

### Installation

```bash
git clone https://github.com/siddhienterprises09/siddhi-devtools.git
cd siddhi-devtools
npm install
npm start
```

Open:

```text
http://localhost:3000
```

The server creates a local access key in `.devmate-access-key` on first launch. Keep this file private.

On Windows, open a second Command Prompt in the project folder and run:

```cmd
type .devmate-access-key
```

On macOS or Linux, run:

```bash
cat .devmate-access-key
```

Paste the key into the dashboard prompt. Do not share this key or commit the file.

## Safety & Privacy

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

An initial local-only VS Code extension is available in `vscode-extension/`. It invokes the locally installed `siddhi` CLI for selected error text. It is not yet packaged or published to the Visual Studio Marketplace. See [the extension guide](docs/VS-CODE-EXTENSION.md).

## CI and code security

GitHub Actions workflow definitions are included for Node.js CI, dependency auditing and CodeQL analysis. Their presence does not mean the workflows have passed; check the Actions tab for run results on the branch.

## Development

Install dependencies:

```bash
npm install
```

Run tests:

```bash
npm test
```

Start the application:

```bash
npm start
```

## Product Roadmap

Planned areas of improvement include:

- Better diagnostic explanations.
- Improved onboarding and user experience.
- Expanded project analysis capabilities.
- Additional developer productivity features.
- DevMate Pro hosted subscription offering.

## DevMate Pro

**Coming Soon**

Paid hosted features and subscription pricing have not yet been announced. Availability will be communicated through the official website.

## Support & Repository

- Website: https://devmate-siddhi.onrender.com/
- GitHub: https://github.com/siddhienterprises09/siddhi-devtools
- npm: https://www.npmjs.com/package/siddhi-devtools

## License

MIT License. See the `LICENSE` file for details.

Copyright (c) 2026 Siddhi Enterprises.