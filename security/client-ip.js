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

  // Trust forwarded values only when the operator explicitly configures the
  // exact proxy-chain length verified for the hosting ingress.
  const hops = Number(env.TRUSTED_PROXY_HOPS);
  if (!Number.isInteger(hops) || hops < 1 || hops > 5) return remote;

  const forwarded = forwardedForHeader(req);
  if (!forwarded) return remote;
  const addresses = forwarded.split(',').map(value => value.trim());
  if (addresses.some(value => !value) || addresses.length < hops) return remote;

  // The trusted suffix contains the client address as observed by the first
  // trusted proxy plus the remaining proxy addresses. Ignore any prefix
  // supplied by the client and validate the entire selected suffix.
  const clientIndex = addresses.length - hops;
  const trustedSuffix = addresses.slice(clientIndex);
  if (!trustedSuffix.every(address => net.isIP(address))) return remote;

  return addresses[clientIndex].toLowerCase();
}

module.exports = { getClientIp };
