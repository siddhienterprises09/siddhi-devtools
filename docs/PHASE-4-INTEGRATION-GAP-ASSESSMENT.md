# Phase 4 — Initial Integration Gap Assessment

**Review date:** 2027-01-01  
**Release-candidate base:** `main` at `78fb2d89af826ae4aec1ef04455db15b4e723bdb`  
**Work branch:** `phase-4-launch-verification`

## Scope and evidence

This assessment compares the current `main` branch with the existing Phase 1 and Phase 2 branches. It is a source-level review only. No live payment, email, database, or production service was contacted.

Reviewed paths include:

- `main:bin/siddhi.js`
- `main:server.js`
- `main:auth.js`
- `main:package.json`
- `phase1-monetization-security:bin/siddhi.js`
- `phase1-monetization-security:server.js`
- `feat/phase-2-automatic-payments:payments/webhook-service.js`
- `feat/phase-2-automatic-payments:payments/email-worker.js`
- Phase 2 payment webhook and email-worker tests

## Confirmed blockers

### P4-B01 — CLI authentication is not integrated into main

**Severity: Critical for paid CLI launch**

The current `main` CLI does not expose the Phase 1 `login`, `whoami`, and `logout` commands. The current `main` server also does not expose the Phase 1 `/api/cli/*` endpoints.

The Phase 1 branch contains:
- Hidden interactive token input rather than command-line token arguments.
- Local credential storage with restrictive permissions.
- CLI identity/subscription lookup.
- Server-side token revocation.
- CLI token issue, identity, and revoke endpoints.

**Impact:** a customer purchase cannot currently be proven to result in authenticated paid CLI access on the current `main` branch.

**Required action:** selectively port the CLI token lifecycle and endpoints onto current `main`, preserving current authentication, database, and production-security changes. Review token expiry, hashing, revocation, account binding, and subscription checks before accepting the port.

### P4-B02 — Phase 2 webhook and email worker are not integrated into main

**Severity: Critical for automatic payment activation**

The Phase 2 branch contains:
- `payments/webhook-service.js`
- `payments/email-worker.js`
- `test/payment-webhook.test.js`
- `test/payment-email-worker.test.js`

These files are absent from current `main`. The current main server labels its payment endpoints as Razorpay Sandbox APIs and performs browser-side server verification, but the Phase 2 webhook lifecycle is not integrated.

**Impact:** automatic webhook-driven activation, refund/dispute lifecycle handling, and queued activation email delivery are not established on the current release candidate.

**Required action:** selectively port and review the webhook service, outbox schema, email worker, routes, and tests. Verify signature validation over the exact raw request body, event idempotency, account/payment association, amount/currency matching, refund totals, dispute transitions, and safe retry behaviour.

### P4-B03 — npm package allowlist omits runtime security and payment modules

**Severity: High**

The current `main:package.json` `files` allowlist includes `server.js`, `auth.js`, and `database/schema.sql`, but does not include the `security/` or `payments/` directories.

The current server imports `./security/subscription-access` and `./payments/order-service`. If these files are excluded from the published tarball, runtime startup or payment functionality will fail for consumers of that package.

**Required action:** inspect `npm pack --dry-run` on the final integration branch and add all required runtime modules to the allowlist. Confirm tests and local development files are not unintentionally shipped.

## Additional observations

### Phase branch divergence

The Phase 1 and Phase 2 branches have diverged significantly from `main`. Whole-branch merges are not recommended. Port only reviewed functionality and tests, then run the complete suite on the resulting branch.

### CI evidence limitation

Passing CI on the current main commit and passing CI on separate PR commits do not establish that the combined Phase 1 + Phase 2 + current security changes work together. A fresh CI run is required on the integrated branch head.

### No live production proof

This review does not verify live Razorpay configuration, email provider credentials, Render environment settings, production database state, backup restoration, or deployed commit identity. These remain separate release gates.

## Recommended integration sequence

1. Port Phase 1 CLI authentication and server endpoints onto this branch.
2. Port Phase 2 webhook and email outbox/worker functionality onto this branch.
3. Resolve schema compatibility and startup ordering.
4. Update npm package allowlist and inspect the packed tarball.
5. Add integration tests covering purchase-to-CLI access and all negative cases.
6. Run CI and CodeQL on the final integration commit.
7. Complete sandbox end-to-end tests and production operational evidence.

## Release decision

**NO-GO — Phase 4 is not complete.**

The current main branch does not contain the complete purchase-to-CLI access path. Do not publish or announce production readiness until the confirmed blockers are resolved and the end-to-end acceptance criteria in `docs/PHASE-4-LAUNCH-VERIFICATION.md` have evidence.

## Safety

No production settings, live payment credentials, customer data, production database, or deployed service were changed during this assessment.
