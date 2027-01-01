# Contributing to DevMate

Thank you for helping improve DevMate.

## Before changing code

1. Open an issue or describe the problem in a pull request.
2. Keep changes focused and compatible with the supported Node.js versions in package.json.
3. Do not include real customer logs, private project files, credentials or payment data.
4. Do not make project diagnosis execute uploaded or selected project code.

## Local workflow

    npm ci
    npm test
    npm start

Open http://localhost:3000 after starting the server.

## Smart Fix safety requirements

- Diagnosis must remain read-only.
- Show a preview before an approval action.
- Applying a change must require explicit approval.
- Rollback must identify the transaction and require a deliberate user action.
- Never claim a build or test passed unless it actually ran and passed.
- Preserve existing files and data unless a change is explicitly requested and reviewed.

## Pull request checklist

- [ ] The change has a clear problem statement.
- [ ] Existing behavior is preserved unless intentionally changed.
- [ ] Input validation and error handling are included.
- [ ] No secrets or personal data are committed.
- [ ] Relevant tests or syntax checks pass.
- [ ] Documentation is updated where needed.
- [ ] Any unverified behavior is clearly disclosed.
