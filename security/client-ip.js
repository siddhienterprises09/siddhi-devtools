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
  if (addresses.length < hops) return remote;

  // Walk from the trusted end of the chain. The address exactly 'hops'
  // positions from the right is the first address not supplied by those
  // trusted proxies. Ignore any untrusted values farther to the left.
  const clientIndex = addresses.length - hops;
  const trustedSuffix = addresses.slice(clientIndex);
  if (!trustedSuffix.every(address => net.isIP(address))) return remote;

  return addresses[clientIndex].toLowerCase();
}

module.exports = { getClientIp };
