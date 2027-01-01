# Security Policy

DevMate handles developer logs, project metadata, account sessions and proposed code changes. Please treat all of these as potentially sensitive.

## Reporting a vulnerability

Do not publish access tokens, passwords, payment details, private project files or an exploitable vulnerability in a public issue.

Use GitHub's Report a vulnerability feature on this repository when it is available. Include:
- A concise description and affected component.
- The impact and conditions needed to reproduce the issue.
- A minimal proof of concept that does not expose real user data.
- Any suggested mitigation.

If private vulnerability reporting is unavailable, contact the repository maintainer through the contact method listed on the official DevMate website. Do not include secrets in the first message.

## Supported security expectations

- Never commit environment files, access keys, session cookies, API tokens or database credentials.
- Keep dependencies and the lockfile reviewed and up to date.
- Keep project diagnosis read-only. Do not execute uploaded project code as part of static scanning.
- Smart Fix changes must remain previewed and explicitly approved before application.
- Report verification honestly. A change that has not been run through the relevant check must be marked unverified.
- Use least-privilege GitHub Actions permissions.

## Scope

This policy covers the source code and workflows in this repository. Hosted-service configuration, external payment-provider accounts and third-party infrastructure have their own security controls and are not automatically covered by repository checks.
