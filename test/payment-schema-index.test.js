'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const schema = fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
const paymentsTable = schema.match(/CREATE TABLE IF NOT EXISTS payments \(([\s\S]*?)\n\);/);
assert.ok(paymentsTable, 'payments table definition must exist');
assert.match(paymentsTable[1], /provider_receipt TEXT,/,
  'fresh schema should declare receipt without an inline unique constraint');
assert.doesNotMatch(paymentsTable[1], /provider_receipt TEXT UNIQUE/,
  'fresh schema must not create a second implicit unique index');
assert.match(schema, /CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_provider_receipt_unique\s+ON payments\(provider_receipt\)/,
  'one explicit unique index must enforce receipt uniqueness');

assert.match(schema, /CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_payment_unique\s+ON subscriptions\(payment_id\)/,
  'one payment must not create multiple subscription entitlements');

console.log('PASS: payment receipt and subscription-payment uniqueness indexes are present.');
