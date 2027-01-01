# Historical Payment Receipt Reconciliation

## Purpose

The payment-recovery migration creates a unique index on
`payments.provider_receipt`. Startup intentionally stops if two or more
non-null rows contain the same receipt. This protects payment history: the
migration never deletes, merges, or rewrites those records automatically.

Use this procedure before deploying the migration to an existing database.
It is an operational runbook, not an automated repair script.

## Before any change

1. Schedule a maintenance window and prevent payment-order creation while
   investigating.
2. Take a verified database backup and confirm that its restore procedure is
   available.
3. Run the reports below using a read-only database role where possible.
4. Preserve the query output and record the database/environment and review
   date in the change ticket.
5. Do not edit payment rows merely to make the unique index succeed.

## Read-only duplicate report

Run this query first. It reports duplicate non-null receipt values and the
number of affected rows, without exposing customer email addresses.

```sql
SELECT
    provider_receipt,
    COUNT(*) AS row_count,
    ARRAY_AGG(id ORDER BY id) AS payment_ids,
    ARRAY_AGG(DISTINCT user_id ORDER BY user_id) AS user_ids,
    ARRAY_AGG(DISTINCT status ORDER BY status) AS statuses
FROM payments
WHERE provider_receipt IS NOT NULL
GROUP BY provider_receipt
HAVING COUNT(*) > 1
ORDER BY row_count DESC, provider_receipt;
```

A summary count matching the migration preflight is:

```sql
SELECT COUNT(*) AS duplicate_receipt_values
FROM (
    SELECT provider_receipt
    FROM payments
    WHERE provider_receipt IS NOT NULL
    GROUP BY provider_receipt
    HAVING COUNT(*) > 1
) AS duplicates;
```

For each reported group, review the complete payment rows read-only:

```sql
SELECT id, user_id, provider, provider_receipt,
       provider_order_id, provider_payment_id,
       amount_paise, currency, status, created_at
FROM payments
WHERE provider_receipt = '<RECEIPT_FROM_REPORT>'
ORDER BY id;
```

Replace the placeholder only with a receipt returned by the report. Treat
receipt values and query output as sensitive operational data.

## Manual reconciliation decision

For every duplicate group:

1. Match each local row against the payment provider's authoritative order
   and payment records using provider order ID, provider payment ID, amount,
   currency, account ownership, status, and timestamps.
2. Determine whether the rows represent one provider order duplicated in
   local history, distinct provider orders incorrectly sharing a receipt, or
   records whose relationship cannot be established.
3. If the evidence is ambiguous, stop. Escalate to the payment/accounting
   owner and provider support; do not guess.
4. Have the authorized data owner approve a documented, row-specific
   reconciliation plan. Preserve the original IDs and a before/after audit
   trail. Any data correction must be performed separately from application
   startup and under the organization's normal database change controls.
5. Re-run both read-only reports. Confirm there are no duplicate non-null
   receipt values and independently verify that all affected payments remain
   accounted for.

This document intentionally does not prescribe UPDATE, DELETE, merge, or
receipt-regeneration statements. The correct repair depends on provider-side
evidence and the business meaning of each historical payment.

## Retry the migration

Only after the data owner approves and verifies reconciliation:

1. Confirm a fresh backup exists.
2. Re-run the read-only duplicate report; it must return zero rows.
3. Apply the reviewed schema migration during the approved maintenance
   window.
4. Verify the unique index exists:

```sql
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = current_schema()
  AND tablename = 'payments'
  AND indexname = 'idx_payments_provider_receipt_unique';
```

5. Verify payment row counts and sampled payment/provider references against
   the pre-migration report.
6. Resume payment traffic only after application health and payment
   verification checks pass.

## Important

- Never run reconciliation against production without explicit authorization.
- Never drop the unique index as a workaround for startup failure.
- Never delete, merge, or rewrite historical payments automatically.
- A successful migration test against a disposable CI database does not
  establish that a particular production database is free of duplicates.
