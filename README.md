# Siddhi DevTools

DevMate is a developer problem-resolution platform by Siddhi Enterprises. This repository contains the Siddhi command-line tools and the DevMate web application.

## Requirements

- Node.js: `^20.19.0`, `^22.13.0`, or `>=24`
- npm

## Install the published CLI

Install Siddhi DevTools globally from npm:

```bash
npm install -g siddhi-devtools
```

Verify the installation:

```bash
siddhi version
siddhi help
```

npm package: https://www.npmjs.com/package/siddhi-devtools

## CLI commands

| Command | Purpose |
|---|---|
| `siddhi help` | Show available commands |
| `siddhi version` | Show installed version |
| `siddhi env` | Check the Node.js environment |
| `siddhi health` | Check project health |
| `siddhi doctor [log-file]` | Diagnose an error log file |
| `siddhi doctor --text <error>` | Diagnose supplied error text |
| `siddhi init <project-name>` | Create a starter Node.js project |
| `siddhi install <package>` | Install an npm package |
| `siddhi uninstall <package>` | Uninstall an npm package |
| `siddhi list` | List top-level installed packages |
| `siddhi search <keyword>` | Search the npm registry |

Example:

```bash
siddhi doctor --text Cannot find module express
```

The CLI Doctor provides pattern-based suggestions. It analyzes supplied text or a log file and does not automatically repair project files.

## DevMate web application

The repository also contains a browser-based developer assistance application with these areas:

- **Build & Error Doctor:** review pasted build, dependency, and runtime errors.
- **Project Scanner:** statically inspect an uploaded ZIP project.
- **Local Project Diagnosis:** inspect a selected local project.
- **Smart Fix:** preview a proposed change, request explicit approval, apply and verify it, and support rollback where available.

### Run locally

Clone the repository and start the web application:

```bash
git clone https://github.com/siddhienterprises09/siddhi-devtools.git
cd siddhi-devtools
npm install
npm start
```

Then open `http://localhost:3000` in your browser. Follow the access-key instructions shown by the local server. Keep your access key private.

### Important safety notes

- ZIP scanning is static inspection; it does not execute the uploaded project.
- Error explanations and suggested fixes are guidance, not a guarantee that a diagnosis is correct.
- Review proposed changes before approving them.
- Do not share private source code, credentials, API keys, or confidential business data unless you understand the risks.

## Development

```bash
npm install
npm test
npm start
```

## Repository

GitHub: https://github.com/siddhienterprises09/siddhi-devtools

## License

MIT. See the `LICENSE` file.

Copyright (c) 2026 Siddhi Enterprises
