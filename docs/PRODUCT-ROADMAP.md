# DevMate Product Roadmap

This document separates repository work from capabilities that still require external accounts, operational decisions or product validation.

## Current repository foundations

- Build & Error Doctor and project diagnosis.
- Review-first Smart Fix workflow.
- Account, session, subscription and payment data structures.
- Admin dashboard code in the hosted workspace.
- GitHub Actions CI and CodeQL workflow definitions.
- Security and contribution policies.
- Initial VS Code extension source scaffold.
- Razorpay payment webhook handler with raw-body HMAC-SHA256 signature verification.
- PostgreSQL-backed webhook route integration tests covering invalid signatures, successful captured payments, duplicate deliveries, malformed signed JSON and unsupported payment events.

These are source-code and CI observations, not a claim that every hosted feature is enabled, production-ready or independently verified.

## Delivery phases

### 1. Reliability and security

- Run the Node.js CI matrix and resolve any failures.
- Review dependency audit findings before changing dependency versions.
- Keep CodeQL enabled and review alerts.
- Verify authentication, authorization, request validation, upload limits and rate limits.
- Preserve read-only diagnosis and explicit Smart Fix approval, apply and rollback steps.

### 2. Developer experience

- Improve onboarding with short, task-based tutorials.
- Add supported examples for Node.js, React, Expo/React Native, Android Gradle and GitHub Actions.
- Publish troubleshooting guides based on verified product behavior.
- Package and validate the VS Code extension on supported operating systems before any marketplace submission.

### 3. Operations dashboard

- Define the metrics before implementing them: service health, diagnostic volume, error categories, successful/failed fix operations and account activity.
- Use aggregated metrics and avoid exposing customer source code, secrets or raw logs in admin views.
- Add team views only after role-based access and tenant isolation are verified.

### 4. Plans and monetization

The repository contains Free/Pro subscription and payment flows. The current Pro order service is configured for ₹499 INR for 30 days. Checkout remains deliberately gated: the hosted checkout route requires explicit Razorpay test mode and a test key ID.

The webhook implementation now:
- Verifies the HMAC-SHA256 signature against the exact raw request body.
- Processes only the `payment.captured` event for subscription activation.
- Matches the pending order/payment against the expected ₹499 INR amount.
- Activates Pro through a database transaction and handles duplicate webhook delivery idempotently.
- Has PostgreSQL-backed route integration coverage in GitHub Actions.

**Still required before offering paid subscriptions to customers:**
- Deploy the merged code to the hosted service.
- Configure the Razorpay sandbox webhook securely outside the repository.
- Complete end-to-end sandbox checks for successful, invalid-signature, duplicate and failed payment events.
- Verify customer-facing subscription status, expiry, cancellation, refund and support handling.
- Review privacy, terms, support and refund information.
- Confirm production monitoring and recovery procedures.

Passing repository CI does not prove that the hosted service is deployed or that Razorpay sandbox checkout works end to end. Do not advertise Pro checkout as available or enable live payments until the release gates above are satisfied and explicitly approved.

### 5. GitHub integration

A GitHub App / Marketplace integration requires an owner-controlled GitHub App registration, callback URL, permissions review, webhook endpoint, secret configuration, privacy policy and Marketplace listing review. Repository code alone cannot complete those external approval steps.

Start with least-privilege read-only repository access. Add write permissions only for a clearly defined, user-approved workflow.

## Release gates

- CI passes on the supported Node.js versions.
- Security findings are reviewed and documented.
- No existing customer data or production configuration is changed by a code-only release.
- User-facing feature claims match verified behavior.
- Payment sandbox behavior is verified end to end before paid checkout is offered.
- Production deployment and package publication happen only as separate, explicitly approved release actions.
