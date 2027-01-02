'use strict';

async function provisionVerifiedAdmin(pool, configuredEmail) {
  const email = typeof configuredEmail === 'string'
    ? configuredEmail.trim().toLowerCase()
    : '';

  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { promoted: false, reason: 'invalid-configured-email' };
  }

  const result = await pool.query(
    `UPDATE users
     SET role = CASE WHEN email_verified = TRUE THEN 'admin' ELSE 'user' END
     WHERE lower(email) = lower($1)
     RETURNING role`,
    [email]
  );

  return {
    promoted: Boolean(result.rows[0] && result.rows[0].role === 'admin')
  };
}

module.exports = { provisionVerifiedAdmin };
