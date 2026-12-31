'use strict';

function isLoopbackRequest(req) {
  const address = String(req && req.socket && req.socket.remoteAddress || '').toLowerCase();
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

module.exports = { isLoopbackRequest };
