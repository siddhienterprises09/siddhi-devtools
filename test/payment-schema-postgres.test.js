'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

async function main() {
  // This test is intentionally locked to the disposable CI database. It must
  // never run against a developer or production database by accident.
  assert.equal(process.env.PGDATABASE, 'devmate_migration_test',
    'refusing to run unless PGDATABASE is the dedicated disposable test database');
  assert.equal(process.env.PGHOST, '127.0.0.1',
    'refusing to run unless PostgreSQL is the local CI service');

  const client = new Client();
  await client.connect();
  try {
    const schema = fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
    await client.query(schema);

    const user = await client.query(
      "INSERT INTO users (email, password_hash) VALUES ('migration-test@example.invalid', 'not-a-real-hash') RETURNING id"
    );
    const userId = user.rows[0].id;

    // Simulate a legacy database with duplicate non-NULL receipts before
    // applying the new unique index. Keep both rows and verify neither changes.
    await client.query('DROP INDEX idx_payments_provider_receipt_unique');
    await client.query(
      "INSERT INTO payments (user_id, provider_receipt, amount_paise) VALUES ($1, 'duplicate-receipt-test', 49900), ($1, 'duplicate-receipt-test', 49900)",
      [userId]
    );

    const before = await client.query(
      "SELECT id, provider_receipt, amount_paise, status FROM payments WHERE provider_receipt = 'duplicate-receipt-test' ORDER BY id"
    );
    assert.equal(before.rowCount, 2);

    await assert.rejects(
      client.query(schema),
      /Cannot create unique provider receipt index: duplicate non-NULL provider_receipt values exist/
    );

    const after = await client.query(
      "SELECT id, provider_receipt, amount_paise, status FROM payments WHERE provider_receipt = 'duplicate-receipt-test' ORDER BY id"
    );
    assert.deepEqual(after.rows, before.rows,
      'failed migration must leave both pre-existing duplicate payment rows unchanged');

    const index = await client.query(
      "SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'idx_payments_provider_receipt_unique'"
    );
    assert.equal(index.rowCount, 0, 'unique index must not be created when duplicate receipts exist');

    console.log('PASS: PostgreSQL applies fresh schema; duplicate legacy receipts abort migration without modifying either payment row.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
