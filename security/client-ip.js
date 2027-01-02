'use strict';

const net = require('node:net');

function forwardedForHeader(req) {
  const distinct = req.headersDistinct && req.headersDistinct['x-forwarded-for'];
  if (Array.isArray(distinct)) return distinct.join(',');
  const value = req.headers && req.headers['x-forwarded-for'];
  return Array.isArray(value) ? value.join(',') : String(value || '');
}

function getClientIp(req, env = process.env) {
  const remote = req && req.socket && req.socket.remoteAddress || 'unknown';
  if (!env || env.RENDER !== 'true') return remote;

  // Only trust the chain when the operator explicitly configures the number
  // of trusted proxy hops. Never select the leftmost value: clients may supply
  // a forged prefix that a proxy appends to rather than replacing.
  const hops = Number(env.TRUSTED_PROXY_HOPS);
  if (!Number.isInteger(hops) || hops < 1 || hops > 5) return remote;

  const forwarded = forwardedForHeader(req);
  if (!forwarded) return remote;

  const addresses = forwarded.split(',').map(value => value.trim());
  if (addresses.some(value => !value)) return remote;
  // The configured contract is exactly one client address followed by the
  // configured number of trusted proxy addresses. Extra values are ambiguous
  // and may contain a client-controlled prefix, so fail closed.
  if (addresses.length !== hops + 1) return remote;
  if (!addresses.every(address => net.isIP(address))) return remote;

  return addresses[0].toLowerCase();
}

module.exports = { getClientIp };
