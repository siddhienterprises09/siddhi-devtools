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

These are source-code observations, not a claim that every hosted feature is enabled, production-ready or independently verified.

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

The repository already contains Free/Pro subscription and payment data structures. Before charging users, define:
- Feature and usage limits for each plan.
- Billing lifecycle, cancellation, refunds and failed-payment handling.
- Provider webhook signature verification and idempotency.
- Admin support and audit history.
- Privacy, terms, support and refund information.

Do not advertise a paid plan as available until checkout, entitlement enforcement, webhook handling and customer support have been verified end to end.

### 5. GitHub integration

A GitHub App / Marketplace integration requires an owner-controlled GitHub App registration, callback URL, permissions review, webhook endpoint, secret configuration, privacy policy and Marketplace listing review. Repository code alone cannot complete those external approval steps.

Start with least-privilege read-only repository access. Add write permissions only for a clearly defined, user-approved workflow.

## Release gates

- CI passes on the supported Node.js versions.
- Security findings are reviewed and documented.
- No existing customer data or production configuration is changed by a code-only release.
- User-facing feature claims match verified behavior.
- Production deployment and package publication happen only as separate, explicitly approved release actions.
