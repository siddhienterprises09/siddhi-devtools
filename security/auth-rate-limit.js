'use strict';

const AUTH_RATE_LIMIT_POLICIES = Object.freeze({
  '/api/auth/register': Object.freeze({ limit: 5, windowMs: 15 * 60 * 1000 }),
  '/api/auth/verify': Object.freeze({ limit: 20, windowMs: 60 * 1000 }),
  '/api/auth/resend-verification': Object.freeze({ limit: 3, windowMs: 60 * 1000 })
});

function getAuthRateLimitPolicy(pathname) {
  return AUTH_RATE_LIMIT_POLICIES[pathname] || null;
}

module.exports = { AUTH_RATE_LIMIT_POLICIES, getAuthRateLimitPolicy };
