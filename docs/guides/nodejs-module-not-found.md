# Fix Node.js Cannot Find Module and ERR_MODULE_NOT_FOUND

**Search description:** Troubleshoot Node.js Cannot find module and ERR_MODULE_NOT_FOUND errors by checking package installation, import paths, module format, and project location.

Node.js reports a module-resolution error when it cannot locate the requested package or file from the importing module.

## Common causes

- The package is not installed in the project.
- The import name or relative path is misspelled.
- The command is running from an unexpected project directory.
- A file extension or package export path is incorrect.
- CommonJS and ECMAScript module configuration do not match the code.

## Troubleshooting steps

1. Read the exact module name and the file that attempted to import it.
2. Confirm the current directory and locate the relevant `package.json`.
3. For an external package, check whether it is declared in dependencies and inspect it with `npm ls package-name`.
4. For a local module, verify the relative path, filename case, and file extension.
5. Check whether the project uses CommonJS or ECMAScript modules and follow that module system consistently.
6. If dependencies are missing, use the project's lockfile and package manager to restore them.
7. Re-run the original command and tests.

Avoid installing a package solely because its name appears in an error. A missing local file or incorrect import path will not be fixed by installing an unrelated registry package.

## Diagnose with DevMate

```bash
npm install -g siddhi-devtools
siddhi doctor --text "Error: Cannot find module express"
```

DevMate's CLI Doctor analyzes the supplied error text and suggests checks. It does not automatically modify project files.

## Before committing

- Confirm the import points to the intended module.
- Review dependency changes.
- Run the application or the relevant test command.
- Do not commit access tokens or private configuration files.

Related: [DevMate npm package](https://www.npmjs.com/package/siddhi-devtools) · [DevMate repository](https://github.com/siddhienterprises09/siddhi-devtools)
