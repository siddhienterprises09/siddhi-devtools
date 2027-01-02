'use strict';

// Forwarded headers are untrusted unless the exact proxy identities are
// verified. A hop count alone cannot distinguish a client-supplied prefix
// from an address inserted by the ingress proxy. Use the TCP peer address
// until a trusted-proxy CIDR/identity policy is configured and tested.
function getClientIp(req) {
  return req && req.socket && req.socket.remoteAddress || 'unknown';
}

module.exports = { getClientIp };
