'use strict';

const { parse } = require('pg-connection-string');

function isPrivateServerAddress(address) {
  if (typeof address !== 'string') return false;
  const normalized = address.toLowerCase().split('/')[0].replace(/^::ffff:/, '');
  const parts = normalized.split('.').map(Number);
  if (parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return parts[0] === 10 || parts[0] === 127 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 169 && parts[1] === 254);
  }
  return normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd') ||
    normalized.startsWith('fe8') || normalized.startsWith('fe9') ||
    normalized.startsWith('fea') || normalized.startsWith('feb');
}

async function assertIsolatedTestDatabase({ pool, connectionString, expectedDatabase, allowSchema, label }) {
  if (allowSchema !== '1') throw new Error('Refusing ' + label + ' without explicit test-only schema opt-in.');
  if (!/^[a-z0-9_]+_tests?$/i.test(expectedDatabase || '')) {
    throw new Error('Refusing ' + label + ': expected a disposable *_test or *_tests database.');
  }
  let config;
  try { config = parse(connectionString); } catch {
    throw new Error('Refusing ' + label + ': invalid PostgreSQL connection string.');
  }
  const hosts = Array.isArray(config.host) ? config.host : [config.host];
  if (hosts.length !== 1 || !['localhost', '127.0.0.1', '::1'].includes(String(hosts[0] || '').toLowerCase()) ||
      String(config.port || '5432') !== '5432' || config.user !== 'devmate' ||
      config.database !== expectedDatabase) {
    throw new Error('Refusing ' + label + ': effective connection must use the dedicated local devmate test database.');
  }
  const result = await pool.query(
    'SELECT current_database() AS name, inet_server_addr()::text AS address, inet_server_port() AS port, current_user AS role'
  );
  const server = result.rows[0];
  if (server?.name !== expectedDatabase || !isPrivateServerAddress(server?.address) ||
      Number(server?.port) !== 5432 || server?.role !== 'devmate') {
    throw new Error('Refusing ' + label + ': connected PostgreSQL metadata mismatch.');
  }
  return server;
}

module.exports = { assertIsolatedTestDatabase, isPrivateServerAddress };
