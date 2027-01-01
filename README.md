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

Follow the access-key instructions displayed by the local server. Keep your access key private.

## Safety & Privacy

- ZIP scanning performs static inspection; it does not execute uploaded project code.
- Review diagnostic suggestions before acting on them.
- Preview proposed changes before approval.
- Applying changes requires an explicit approval step.
- Rollback is available where supported by the application.
- Never share passwords, API keys, access tokens, or confidential source code unnecessarily.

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


## Troubleshooting Guides

Use these focused guides to investigate common developer errors:

- [Fix npm ERESOLVE dependency conflicts](docs/guides/npm-eresolve-dependency-conflict.md)
- [Fix Node.js Cannot Find Module errors](docs/guides/nodejs-module-not-found.md)
- [Troubleshoot Android Gradle build failures](docs/guides/android-gradle-build-failed.md)

Each guide explains common causes, a review-first troubleshooting sequence, and how to start with DevMate's CLI Doctor. The guides provide diagnostic starting points, not guaranteed fixes.

## Use DevMate in GitHub Actions

DevMate includes a local composite-free JavaScript Action definition at the repository root. Reference the repository at a reviewed release tag or commit SHA:

```yaml
name: Diagnose build log

on:
  workflow_dispatch:

jobs:
  diagnose:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Diagnose with DevMate
        uses: siddhienterprises09/siddhi-devtools@<reviewed-commit-sha>
        with:
          log-file: build.log
```

Alternatively, supply error text:

```yaml
      - name: Diagnose error text
        uses: siddhienterprises09/siddhi-devtools@<reviewed-commit-sha>
        with:
          error-text: "npm ERR! ERESOLVE unable to resolve dependency tree"
```

Provide exactly one of `error-text` or `log-file`. A log file must be a regular file inside the GitHub workspace. The Action runs the published npm CLI using the selected `package-version` (default: `latest`); use a reviewed, immutable release reference for reproducible workflows. DevMate diagnosis is advisory and does not apply code changes.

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