# Phase 4 — Launch Verification

## Purpose

Verify the complete customer journey from a completed purchase to authenticated CLI access before declaring DevMate production-ready.

This phase is a release gate, not a production deployment. All automated payment tests must use sandbox credentials, synthetic accounts, and an isolated disposable database.

## Release-candidate baseline

- Base branch: `main`
- Baseline commit reviewed: `78fb2d89af826ae4aec1ef04455db15b4e723bdb`
- Integration work branch: `phase-4-launch-verification`

Earlier phase branches are not to be merged wholesale. They have diverged from `main`; functionality must be reviewed and ported selectively so later payment, database, and security fixes are preserved.

## Workstreams and acceptance criteria

### 1. Purchase-to-CLI access

- [ ] A customer can register and verify their email using the supported flow.
- [ ] A customer can create a payment order for the intended plan.
- [ ] A payment is accepted only after server-side verification of the provider signature and authoritative captured-payment state.
- [ ] The verified payment is associated with the correct account, order, amount, currency, and plan.
- [ ] Duplicate webhook deliveries and repeated verification requests are idempotent.
- [ ] Subscription activation is committed only after valid payment verification.
- [ ] Activation email delivery is reliable, retryable, and does not expose credentials or payment secrets.
- [ ] The customer can authenticate the CLI and retrieve their own subscription status.
- [ ] The CLI receives paid access only while the subscription is active and not suspended or expired.
- [ ] Logout/revocation invalidates the relevant CLI credential.
- [ ] Usage limits are enforced server-side, including concurrent requests and reset boundaries.

### 2. Negative and abuse-case tests

- [ ] Invalid, missing, or mismatched payment signatures are rejected.
- [ ] Uncaptured, failed, cancelled, or expired payments do not activate subscriptions.
- [ ] Cross-account order/payment references are rejected.
- [ ] Replayed webhook events do not create duplicate entitlements or emails.
- [ ] Expired, suspended, revoked, and malformed CLI tokens are denied.
- [ ] Rate-limit storage failures fail safely and return controlled errors.
- [ ] Client-supplied plan, amount, account ID, or entitlement claims are never trusted.
- [ ] Secrets and sensitive payment details are absent from logs and API error responses.

### 3. Security review

- [ ] Authentication and session/token lifecycle reviewed.
- [ ] Payment signature verification and webhook replay protection reviewed.
- [ ] Authorization checks bind every payment and subscription operation to the authenticated account.
- [ ] SQL uses parameterized queries and database constraints enforce uniqueness/integrity.
- [ ] Production TLS, proxy trust, CORS, rate limits, and security headers reviewed.
- [ ] npm package contents include all required runtime files and exclude secrets, local data, and test fixtures containing sensitive values.
- [ ] Dependency and CodeQL checks pass on the final integration commit.

### 4. Production-readiness checks

- [ ] Required environment variables are documented and validated at startup.
- [ ] Production payment and email providers are configured by the operator; no credentials are committed.
- [ ] Database migration and rollback expectations are documented.
- [ ] PostgreSQL backup and restore procedure is documented and a restore drill is evidenced.
- [ ] Windows first-run installation and CLI authentication are verified on a clean test environment.
- [ ] Health/readiness endpoints accurately represent required dependencies.
- [ ] CI passes on the final branch head.
- [ ] A deployment commit and deployed service version are independently verified before any launch claim.

## Required automated test journey

Use an isolated test database and payment-provider sandbox:

1. Create a synthetic customer.
2. Complete email verification.
3. Create a plan/order using server-defined pricing.
4. Simulate a successful captured payment through the provider's supported sandbox mechanism.
5. Deliver the signed webhook, including a duplicate delivery.
6. Confirm exactly one valid subscription entitlement is created.
7. Authenticate the CLI and confirm the customer's own paid entitlement.
8. Exercise an allowed paid operation and verify server-side usage accounting.
9. Revoke/logout the CLI credential and confirm access is denied.
10. Expire or suspend the test subscription and confirm paid access is denied.
11. Repeat with invalid signature, wrong account, uncaptured payment, and replay cases; confirm no entitlement is granted.

## Evidence required before launch

For each check, record the commit SHA, test command or workflow URL, result, and any limitations. A passing CI run alone does not prove a real provider transaction, production email delivery, deployed configuration, backup restoration, or Windows first-run behaviour.

## Explicit release blockers

The launch must remain blocked if any of the following is unresolved:

- A paid purchase cannot be traced to a verified CLI entitlement.
- Any invalid, replayed, or cross-account payment can grant access.
- Expired, suspended, or revoked subscriptions retain paid access.
- Required production configuration is missing or unsafe.
- Backup/restore or clean Windows first-run verification is absent.
- Final CI/security checks fail or have not run on the release-candidate commit.

## Safety boundaries

- Do not use real customer accounts, payment identifiers, email addresses, or payment credentials in test fixtures.
- Do not enable live payments, send live transactional emails, change production environment variables, run production migrations, deploy, publish npm packages, or merge this branch without explicit approval.
- Use synthetic data and sandbox services for all purchase-flow tests.
