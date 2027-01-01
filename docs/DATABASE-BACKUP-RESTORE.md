# PostgreSQL backup and restore runbook

This runbook is an operational release gate. It does not run automatically and must be rehearsed by an authorized operator before production launch.

## Safety rules

- Never place a database password in a command, script, ticket, screenshot, or chat.
- Use the hosting provider's protected environment/secret store for connection details.
- Keep backup files encrypted at rest and restrict access to authorized operators.
- Restore only into a separate, isolated database. Never rehearse by restoring over production.
- Record the backup timestamp, source database identity, restore target, operator, and validation outcome without recording credentials or customer data.

## Create a logical backup

Use a trusted machine with PostgreSQL client tools installed. Configure PGHOST, PGPORT, PGDATABASE, PGUSER, and PGSSLMODE through a protected environment or .pgpass file with restrictive permissions. Allow pg_dump to request a password interactively if necessary.

```sh
pg_dump --format=custom --no-owner --no-acl --file="devmate-backup.dump"
```

Confirm the file exists, has a plausible non-zero size, and can be listed:

```sh
pg_restore --list "devmate-backup.dump"
```

Move the backup to the approved encrypted backup location and verify its checksum after transfer.

## Restore rehearsal into a separate database

Create an empty database with a unique rehearsal name on an isolated PostgreSQL instance or approved non-production server. Confirm the target database name and host before running the restore.

```sh
createdb devmate_restore_rehearsal
pg_restore --no-owner --no-acl --exit-on-error --dbname="devmate_restore_rehearsal" "devmate-backup.dump"
```

Do not use a production connection string for the target. Keep the source and target connection settings separate.

## Validate the restored database

Run read-only checks against the rehearsal database:

```sql
SELECT COUNT(*) FROM users;
SELECT COUNT(*) FROM subscriptions;
SELECT COUNT(*) FROM payments;
SELECT COUNT(*) FROM sessions;
SELECT COUNT(*) FROM email_verification_tokens;
SELECT COUNT(*) FROM rate_limit_counters;
```

Compare row counts with the backup-time record where available. Confirm expected tables, indexes, constraints, and schema version. Perform an application smoke test using a non-production application configuration and test accounts only.

## Render proxy client-IP configuration

The application reads a forwarded client address only when the deployment explicitly sets TRUSTED_PROXY_HOPS. Set it only after verifying the exact X-Forwarded-For chain produced by the deployed Render ingress. The value must be an integer from 1 to 5 and represents the trusted proxy addresses appended after the client address. The request header must contain exactly one client address plus that many proxy addresses; otherwise the application safely falls back to the TCP peer address.

Do not guess this value. Verify the live ingress chain using an authorized test request and compare it with the service's observed socket peer. If the chain cannot be established reliably, leave TRUSTED_PROXY_HOPS unset; this prevents client-controlled IP spoofing but can cause requests to share the proxy's rate-limit bucket. Re-test login and API throttling after any ingress or hosting change.

## Rate-limit counter retention

Rate-limit rows are operational counters, not customer records. Schedule a controlled maintenance task to delete rows older than 48 hours. Run in small batches to limit lock duration:

```sql
WITH expired AS (
  SELECT bucket_key
  FROM rate_limit_counters
  WHERE updated_at < NOW() - INTERVAL '48 hours'
  ORDER BY updated_at
  LIMIT 5000
)
DELETE FROM rate_limit_counters AS counters
USING expired
WHERE counters.bucket_key = expired.bucket_key
  AND counters.updated_at < NOW() - INTERVAL '48 hours';
```

Repeat until zero rows are deleted. Schedule through the approved database maintenance mechanism; do not add an unreviewed application-side cleanup query to every request.

## Release evidence

Before production release, record:
- Backup provider and retention policy.
- Timestamp and checksum of a recent successful backup.
- Restore rehearsal date and isolated target identity.
- Successful schema/table/index checks and application smoke test.
- Recovery time observed and any corrective actions.

A CI migration test is not a backup, and a successful backup command is not proof of recoverability.