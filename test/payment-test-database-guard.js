'use strict';

const net = require('node:net');
const { parse } = require('pg-connection-string');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function isPrivateServerAddress(address) {
  if (typeof address !== 'string') return false;
  const normalized = address.toLowerCase().split('/')[0].replace(/^::ffff:/, '');
  const family = net.isIP(normalized);
  if (family === 0) return false;
  if (family === 4) {
    const octets = normalized.split('.').map(Number);
    return octets[0] === 10 ||
      octets[0] === 127 ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168) ||
      (octets[0] === 169 && octets[1] === 254);
  }
  return normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb');
}

function parseEffectiveConnection(connectionString) {
  let config;
  try {
    config = parse(connectionString);
  } catch {
    throw new Error('Refusing payment test: PostgreSQL connection string could not be parsed.');
  }
  const hosts = Array.isArray(config.host) ? config.host : [config.host];
  if (hosts.length !== 1 || !LOOPBACK_HOSTS.has(String(hosts[0] || '').toLowerCase())) {
    throw new Error('Refusing payment test: effective PostgreSQL host must be a single loopback host.');
  }
  if (String(config.port || '5432') !== '5432') {
    throw new Error('Refusing payment test: effective PostgreSQL port must be 5432.');
  }
  if (config.user !== 'devmate') {
    throw new Error('Refusing payment test: PostgreSQL role must be the dedicated devmate test role.');
  }
  return config;
}

async function assertPaymentTestDatabase({
  pool,
  connectionString,
  expectedDatabase,
  allowDestructive,
  label = 'payment test'
}) {
  if (allowDestructive !== '1') {
    throw new Error('Refusing ' + label + ' database writes without explicit test-only opt-in.');
  }
  if (!expectedDatabase || !/^[a-z0-9_]+$/i.test(expectedDatabase) || !/_tests?$/i.test(expectedDatabase)) {
    throw new Error('Refusing ' + label + ': expected database must have a disposable *_test or *_tests name.');
  }
  const config = parseEffectiveConnection(connectionString);
  if (config.database !== expectedDatabase) {
    throw new Error('Refusing ' + label + ': effective connection database does not match the expected test database.');
  }

  const result = await pool.query(
    'SELECT current_database() AS name, inet_server_addr()::text AS address, inet_server_port() AS port, current_user AS role'
  );
  const server = result.rows[0];
  if (
    server?.name !== expectedDatabase ||
    !isPrivateServerAddress(server?.address) ||
    Number(server?.port) !== 5432 ||
    server?.role !== 'devmate'
  ) {
    throw new Error('Refusing ' + label + ': connected PostgreSQL metadata mismatch. ' + JSON.stringify({ database: server?.name, address: server?.address, port: server?.port, role: server?.role }));
  }
  return server;
}

module.exports = { assertPaymentTestDatabase, isPrivateServerAddress, parseEffectiveConnection };
