# DevMate PostgreSQL Backup and Restore Runbook

This runbook describes a safe, provider-neutral process for protecting the PostgreSQL database used by DevMate. It is documentation only: no production database, backup, restore, or Render service is changed by following a Git commit.

## 1. Before a production change

- Identify the exact production database and its provider.
- Confirm who is authorized to approve backup, restore, and cutover actions.
- Schedule a maintenance window if the planned operation may interrupt writes.
- Confirm available storage, retention policy, encryption, and access controls.
- Record the current application commit and database migration/schema version.
- Never paste database URLs, passwords, SMTP credentials, access keys, or backup contents into GitHub issues, commits, chat, or logs.

Do not proceed if the database identity or recovery owner is unclear.

## 2. Create a backup

Prefer the managed PostgreSQL provider's automated backup and point-in-time recovery facilities when available. Confirm the retention period and recovery-point objective with the provider.

For an additional logical backup, use an approved secure workstation and a protected environment variable. Do not place credentials directly in shell history or command arguments.

Example using PostgreSQL client tools:

```sh
pg_dump --format=custom --no-owner --no-acl --file=devmate-prechange.dump "$DATABASE_URL"
```

Protect the resulting file as sensitive production data. Encrypt it at rest and in transit, restrict access, and store it outside the application repository. Record the backup timestamp, database identity, file size, and a cryptographic checksum in the approved operations record. A checksum verifies file integrity; it does not prove the backup can be restored.

## 3. Verify the backup safely

- Confirm the backup command exited successfully.
- Confirm the output file is non-empty and readable by PostgreSQL tools.
- Verify the checksum after copying it to the approved backup location.
- Keep the original backup immutable while testing a copy.
- Do not use a live production database as the restore-test target.

## 4. Rehearse restore to a separate database

Provision a new, isolated PostgreSQL database with appropriate access controls. Confirm its database name and host before restoring. The restore target must not be the production database.

Example:

```sh
createdb "$RESTORE_TEST_DATABASE"
pg_restore --exit-on-error --no-owner --no-acl --dbname="$RESTORE_TEST_DATABASE" devmate-prechange.dump
```

The commands above are examples only. Review provider-specific connection requirements and confirm the target identity before execution. Never substitute the production connection string for the isolated restore-test target.

After restore, verify:
- expected tables and indexes exist;
- user, session, subscription, and payment record counts are plausible;
- payment identifiers and receipt uniqueness constraints remain valid;
- email-verification token tables and expiry columns exist;
- the application can connect using the intended TLS verification settings;
- the application health endpoint reports healthy against the restored test database.

Do not send real customer emails, initiate payments, or expose restored personal data during the rehearsal. Use restricted access and synthetic test accounts where possible.

## 5. Production recovery or cutover

A production restore, point-in-time recovery, or database URL switch is a high-impact operation and requires explicit approval from the authorized owner.

Before approval:
- identify the recovery point and expected data-loss window;
- confirm the restore target and current production database separately;
- preserve the original database and backup;
- document application compatibility with the restored schema;
- define rollback criteria and the person responsible for the decision.

After approval, follow the database provider's documented recovery procedure. Do not overwrite or delete the original production database as part of an initial recovery attempt. Validate application health and critical read-only checks before reopening writes.

## 6. Recovery evidence to retain

Record:
- database provider and non-secret database identifier;
- backup and restore timestamps;
- backup checksum and storage location reference;
- restore-test database identifier;
- schema and application commit;
- validation results and any warnings;
- approver and operator;
- final recovery decision.

Never store credentials, raw database dumps, or customer records in this repository.

## 7. Current release gate

A passing GitHub CI run does not prove that a production backup exists or that a restore has succeeded. Production database recovery remains unverified until an authorized operator completes and records a restore rehearsal using the actual provider configuration.
