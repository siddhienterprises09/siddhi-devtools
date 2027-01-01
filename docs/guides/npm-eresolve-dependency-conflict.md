# Fix npm ERESOLVE: Unable to Resolve Dependency Tree

**Search description:** Understand the npm ERESOLVE dependency-tree error, inspect peer dependency requirements, and resolve version conflicts safely.

The npm `ERESOLVE` error means npm could not construct a dependency tree that satisfies the declared package and peer-dependency requirements.

## Common causes

- Two packages require incompatible versions of the same dependency.
- A package's peer dependency range does not include the installed version.
- The project manifest and lockfile describe different dependency states.
- A package release changed its peer-dependency requirements.

## Troubleshooting steps

1. Read the complete ERESOLVE report and identify the packages named under `Found` and `Could not resolve dependency`.
2. Inspect the current dependency tree with `npm ls`.
3. Check the peer-dependency range published by each conflicting package.
4. Select package versions whose peer-dependency ranges overlap.
5. Update the manifest deliberately, then regenerate the lockfile with the project's chosen npm version.
6. Run `npm ci` and the project's tests in a clean working tree.

Do not begin with `--force` or `--legacy-peer-deps`. Those flags can bypass compatibility checks and may install a dependency combination the packages do not support.

## Diagnose with DevMate

Install the CLI and pass the error text:

```bash
npm install -g siddhi-devtools
siddhi doctor --text "npm ERR! ERESOLVE unable to resolve dependency tree"
```

DevMate provides pattern-based guidance. Confirm the actual package requirements from the full npm report before changing dependencies.

## Before committing

- Confirm the intended package manager.
- Review the manifest and lockfile diff.
- Run the project's tests.
- Keep the original lockfile available until the change is verified.

Related: [DevMate npm package](https://www.npmjs.com/package/siddhi-devtools) · [DevMate repository](https://github.com/siddhienterprises09/siddhi-devtools)
