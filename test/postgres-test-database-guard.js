'use strict';

const net = require('node:net');
const { parse } = require('pg-connection-string');

function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  const normalized = address.toLowerCase().replace(/^::ffff:/, '');
  return normalized === '::1' || normalized.startsWith('127.');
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
  if (server?.name !== expectedDatabase || !isLoopbackAddress(server?.address) ||
      Number(server?.port) !== 5432 || server?.role !== 'devmate') {
    throw new Error('Refusing ' + label + ': connected PostgreSQL metadata mismatch.');
  }
  return server;
}

module.exports = { assertIsolatedTestDatabase, isLoopbackAddress };
