'use strict';

const fs = require('fs');

function buildDatabasePoolConfig(env = process.env) {
  if (!env.DATABASE_URL) return null;

  let parsed;
  try {
    parsed = new URL(env.DATABASE_URL);
  } catch (_) {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL.');
  }

  const production = env.NODE_ENV === 'production' || env.RENDER === 'true';
  const urlSslMode = parsed.searchParams.get('sslmode');
  const defaultSslMode = 'verify-full';
  const sslMode = String(env.PGSSLMODE || urlSslMode || defaultSslMode).toLowerCase();

  if (sslMode === 'disable') {
    if (production) {
      throw new Error('PGSSLMODE=disable is not permitted in production.');
    }
    return {
      connectionString: env.DATABASE_URL,
      ssl: false,
      max: 5,
      connectionTimeoutMillis: 10000
    };
  }

  if (!['verify-full', 'verify-ca', 'require'].includes(sslMode)) {
    throw new Error('Unsupported or insecure PGSSLMODE. Use verify-full, verify-ca, or require.');
  }

  if (production && sslMode !== 'verify-full') {
    throw new Error('Production PostgreSQL connections require PGSSLMODE=verify-full for certificate and hostname validation.');
  }

  for (const key of ['sslmode', 'sslrootcert']) parsed.searchParams.delete(key);
  for (const key of ['sslcert', 'sslkey', 'sslpassword']) {
    if (parsed.searchParams.has(key)) {
      throw new Error('Client-certificate query parameters are not supported; configure the PostgreSQL client certificate explicitly.');
    }
  }

  const ssl = { rejectUnauthorized: sslMode !== 'require' };
  if (env.PGSSLROOTCERT) {
    ssl.ca = fs.readFileSync(env.PGSSLROOTCERT, 'utf8');
  }

  return {
    connectionString: parsed.toString(),
    ssl,
    max: 5,
    connectionTimeoutMillis: 10000
  };
}

module.exports = { buildDatabasePoolConfig };
