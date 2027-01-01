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

  // Never trust a forwarded address unless the deployment explicitly declares
  // its exact proxy-hop count. An unexpected chain fails closed to the socket
  // peer rather than allowing a caller to choose an arbitrary rate-limit key.
  const hops = Number(env.TRUSTED_PROXY_HOPS);
  if (!Number.isInteger(hops) || hops < 1 || hops > 5) return remote;

  const forwarded = forwardedForHeader(req);
  const addresses = forwarded.split(',').map(value => value.trim());
  if (addresses.length !== hops + 1) return remote;

  const client = addresses[0];
  return net.isIP(client) ? client.toLowerCase() : remote;
}

module.exports = { getClientIp };
