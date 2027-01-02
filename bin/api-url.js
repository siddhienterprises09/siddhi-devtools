'use strict';

const DEFAULT_API_URL = 'https://devmate-siddhi.onrender.com';
const DEFAULT_API_HOST = 'devmate-siddhi.onrender.com';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function resolveApiBase(env = process.env) {
  const raw = typeof env.DEVMATE_API_URL === 'string' && env.DEVMATE_API_URL.trim()
    ? env.DEVMATE_API_URL.trim()
    : DEFAULT_API_URL;

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid DevMate API URL.');
  }

  if (url.username || url.password) throw new Error('DevMate API URL must not contain credentials.');
  if (url.port && !LOOPBACK_HOSTS.has(url.hostname.toLowerCase().replace(/^\\[|\\]$/g, ''))) throw new Error('Custom ports are permitted only for local development endpoints.');
  if (url.search || url.hash) throw new Error('DevMate API URL must not contain a query string or fragment.');

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = LOOPBACK_HOSTS.has(hostname);
  const isProduction = String(env.NODE_ENV || '').toLowerCase() === 'production';

  if (url.protocol === 'http:') {
    if (isProduction || env.DEVMATE_ALLOW_INSECURE_LOCAL_API !== '1' || !isLoopback) {
      throw new Error('HTTP is permitted only for explicitly enabled local development loopback endpoints.');
    }
  } else if (url.protocol !== 'https:') {
    throw new Error('DevMate API URL must use HTTPS.');
  }

  if (isProduction && hostname !== DEFAULT_API_HOST) {
    throw new Error('Production CLI authentication is restricted to the official DevMate API host.');
  }

  if (!isLoopback && hostname !== DEFAULT_API_HOST) {
    const trusted = String(env.DEVMATE_TRUSTED_API_HOSTS || '')
      .split(',')
      .map(value => value.trim().toLowerCase())
      .filter(Boolean);
    if (isProduction || !trusted.includes(hostname)) {
      throw new Error('DevMate API host is not trusted. Add an HTTPS staging host to DEVMATE_TRUSTED_API_HOSTS outside production.');
    }
  }

  return url.toString().replace(/\/$/, '');
}

module.exports = { resolveApiBase };
