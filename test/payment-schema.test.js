'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const schema = fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
const duplicateGuard = schema.indexOf('-- Detect historical receipt collisions before enforcing uniqueness.');
const uniqueIndex = schema.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_provider_receipt_unique');
assert.notEqual(duplicateGuard, -1, 'migration must detect duplicate non-NULL receipts');
assert.ok(uniqueIndex > duplicateGuard, 'duplicate preflight must run before unique index creation');
assert.match(schema.slice(duplicateGuard, uniqueIndex), /provider_receipt IS NOT NULL/);
assert.match(schema.slice(duplicateGuard, uniqueIndex), /RAISE EXCEPTION/);
assert.match(schema.slice(duplicateGuard, uniqueIndex), /DO\s+\$\$[\s\S]*?BEGIN[\s\S]*?END\s+\$\$;/,
  'duplicate preflight must use valid PostgreSQL dollar-quoted DO block delimiters');
assert.doesNotMatch(schema.slice(duplicateGuard, uniqueIndex), /\b(?:DELETE|UPDATE)\s+payments\b/i,
  'migration must never silently modify existing payment records');

assert.match(schema, /ADD COLUMN IF NOT EXISTS payment_id BIGINT REFERENCES payments\(id\)/,
  'subscriptions must link Pro entitlements to their originating payment');
assert.match(schema, /CREATE TABLE IF NOT EXISTS payment_disputes/,
  'dispute lifecycle must be durably recorded');
assert.match(schema, /CREATE TABLE IF NOT EXISTS payment_refunds/,
  'refund identifiers and amounts must be durably recorded');
assert.match(schema, /'suspended'/,
  'subscription schema must support dispute suspension');
const statusMigration = schema.slice(schema.lastIndexOf('DO $'));
assert.match(statusMigration, /conname = 'subscriptions_status_check'/,
  'status migration must target only the known legacy constraint');
assert.doesNotMatch(statusMigration, /FOR\s+constraint_row\s+IN|pg_get_constraintdef\(oid\)\s+ILIKE\s+'%status%'/i,
  'status migration must not drop unrelated subscription CHECK constraints');
assert.match(statusMigration, /^DO\\s+\\$\\$[\\s\\S]*?BEGIN[\\s\\S]*?END\\s+\\$\\$;\\s*$/,
  'final status migration must use valid PostgreSQL dollar-quoted DO block delimiters');
assert.match(statusMigration, /DROP CONSTRAINT subscriptions_status_check/,
  'status migration may drop only the known legacy status constraint');
assert.match(statusMigration, /ADD CONSTRAINT subscriptions_status_check/,
  'status migration must recreate the supported status constraint');
assert.match(statusMigration, /NOT ILIKE '%suspended%'/,
  'status migration should preserve an already-updated status constraint');
assert.doesNotMatch(statusMigration, /DROP CONSTRAINT\\s+(?!subscriptions_status_check)/i,
  'status migration must preserve unrelated subscription constraints');

console.log('PASS: payment receipt and refund/dispute schema guards are present.');
