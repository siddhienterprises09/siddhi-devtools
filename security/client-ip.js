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

  // Render documents X-Forwarded-For for client IPs. Walk from the right:
  // trusted ingress proxies append their observed peer, while caller-supplied
  // leftmost values must never override the address appended by the edge.
  const forwarded = forwardedForHeader(req);
  const addresses = forwarded.split(',');
  for (let index = addresses.length - 1; index >= 0; index--) {
    const candidate = addresses[index].trim();
    if (net.isIP(candidate)) return candidate.toLowerCase();
  }
  return remote;
}

module.exports = { getClientIp };
