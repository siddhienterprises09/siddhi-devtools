'use strict';

const crypto = require('crypto');
const { promisify } = require('util');
const nodemailer = require('nodemailer');
const { consumeRateLimit } = require('./security/rate-limit');
const { getClientIp } = require('./security/client-ip');

const scrypt = promisify(crypto.scrypt);
const SESSION_DAYS = 7;
const COOKIE_NAME = 'devmate_session';
const MAX_LOGIN_ATTEMPTS = 10;
const LOGIN_RATE_WINDOW = 15 * 60 * 1000;

function smtpConfig() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const baseUrl = process.env.APP_BASE_URL;

  if (!host || !user || !pass || !baseUrl ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }

  const production = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  const localDevelopmentUrl = parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  const secureProductionUrl = parsed.protocol === 'https:' &&
    !parsed.username && !parsed.password && !parsed.search && !parsed.hash;

  if (production ? !secureProductionUrl : !(secureProductionUrl || localDevelopmentUrl)) {
    return null;
  }

  // Restrict SMTP submission to implicit TLS (465) or mandatory STARTTLS (587).
  if (port !== 465 && port !== 587) return null;
  const secure = port === 465;
  const from = process.env.SMTP_FROM || user;
  if (/[\r\n]/.test(host + user + from)) return null;

  return {
    host,
    port,
    user,
    pass,
    baseUrl: parsed.origin,
    from,
    secure
  };
}

function createMailer(config) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: !config.secure,
    tls: { minVersion: 'TLSv1.2' },
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
}

async function verifySmtpConfiguration() {
  const config = smtpConfig();
  if (!config) return false;

  const transporter = createMailer(config);
  try {
    await transporter.verify();
    return true;
  } catch {
    return false;
  } finally {
    transporter.close();
  }
}

async function sendVerificationEmail(email, token) {
  const config = smtpConfig();
  if (!config) return false;

  const transporter = createMailer(config);
  const link = config.baseUrl + '/?verify=' + encodeURIComponent(token);

  await transporter.sendMail({
    from: config.from,
    to: email,
    subject: 'Verify your DevMate email address',
    text:
      'Welcome to DevMate.\n\n' +
      'Verify your email using this link:\n' + link +
      '\n\nThis link expires in 30 minutes. If you did not create this account, ignore this email.',
    html:
      '<p>Welcome to DevMate.</p>' +
      '<p><a href="' + link + '">Verify your email address</a></p>' +
      '<p>This link expires in 30 minutes. If you did not create this account, ignore this email.</p>'
  });

  return true;
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 64);
  return salt + ':' + hash.toString('hex');
}

async function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;

  const [salt, original] = parts;
  if (!/^[a-f0-9]{32}$/i.test(salt) ||
      !/^[a-f0-9]{128}$/i.test(original)) return false;

  const actual = await scrypt(password, salt, 64);
  return crypto.timingSafeEqual(actual, Buffer.from(original, 'hex'));
}

function parseCookies(req) {
  const cookies = {};
  const header = req.headers.cookie || '';

  for (const item of header.split(';')) {
    const index = item.indexOf('=');
    if (index < 0) continue;
    const key = item.slice(0, index).trim();
    const value = item.slice(index + 1).trim();
    if (key) cookies[key] = value;
  }

  return cookies;
}

function makeCookie(token, maxAge) {
  return COOKIE_NAME + '=' + token +
    '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=' + maxAge;
}

function clearCookie() {
  return COOKIE_NAME + '=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function checkLoginRate(pool, ip) {
  return consumeRateLimit(pool, 'login:' + ip, MAX_LOGIN_ATTEMPTS, LOGIN_RATE_WINDOW);
}

async function issueVerification(pool, userId, email, options = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const enforceCooldown = options.enforceCooldown === true;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    if (enforceCooldown) {
      // Serialize resends across app instances without taking the user row lock.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('devmate-email-verification:' || $1::text, 0))",
        [userId]
      );
      const recent = await client.query(
        'SELECT id FROM email_verification_tokens WHERE user_id = $1 AND created_at > NOW() - INTERVAL \'60 seconds\' FOR UPDATE',
        [userId]
      );
      if (recent.rows.length > 0) {
        await client.query('ROLLBACK');
        return false;
      }
    }

    await client.query(
      'DELETE FROM email_verification_tokens WHERE user_id = $1',
      [userId]
    );
    await client.query(
      'INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL \'30 minutes\')',
      [userId, hashToken(token)]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  await sendVerificationEmail(email, token);
  return true;
}

async function register(pool, email, password) {
  email = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return { status: 400, error: 'Enter a valid email address.' };
  }

  if (typeof password !== 'string' ||
      password.length < 12 || password.length > 128) {
    return { status: 400, error: 'Password must be 12 to 128 characters.' };
  }

  const production = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  const verificationRequired = Boolean(smtpConfig());

  // Production accounts must never be created unless SMTP configuration is
  // structurally valid and the server accepts a connection/authentication check.
  // Development may continue to use unverified local accounts.
  if (production && (!verificationRequired || !(await verifySmtpConfiguration()))) {
    return {
      status: 503,
      error: 'Email verification is temporarily unavailable. Please try again later.'
    };
  }
  const passwordHash = await hashPassword(password);
  const client = await pool.connect();
  let user;

  try {
    await client.query('BEGIN');

    const result = await client.query(
      'INSERT INTO users (email, password_hash, verification_required) VALUES ($1, $2, $3) RETURNING id, email, created_at',
      [email, passwordHash, verificationRequired]
    );

    user = result.rows[0];

    await client.query(
      "INSERT INTO subscriptions (user_id, plan, status) VALUES ($1, 'free', 'inactive')",
      [user.id]
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      return { status: 409, error: 'An account with this email already exists.' };
    }
    throw error;
  } finally {
    client.release();
  }

  if (verificationRequired) {
    try {
      await issueVerification(pool, user.id, user.email);
      return {
        status: 201,
        success: true,
        verificationRequired: true,
        message: 'Account created. Check your email to verify your account.'
      };
    } catch (error) {
      console.error('Verification email could not be sent:', error.message);
      return {
        status: 201,
        success: true,
        verificationRequired: true,
        verificationEmailSent: false,
        message: 'Account created, but verification email could not be sent. Please use Resend verification.'
      };
    }
  }

  return {
    status: 201,
    success: true,
    verificationRequired: false,
    user
  };
}

async function verifyEmail(pool, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) {
    return { status: 400, error: 'Invalid or expired verification link.' };
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const result = await client.query(
      'SELECT id, user_id FROM email_verification_tokens WHERE token_hash = $1 AND expires_at > NOW() FOR UPDATE',
      [hashToken(token)]
    );

    const row = result.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return { status: 400, error: 'Invalid or expired verification link.' };
    }

    await client.query(
      'UPDATE users SET email_verified = TRUE WHERE id = $1',
      [row.user_id]
    );

    await client.query(
      'DELETE FROM email_verification_tokens WHERE user_id = $1',
      [row.user_id]
    );

    await client.query('COMMIT');
    return { status: 200, success: true, message: 'Email verified. You can now login.' };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function resendVerification(pool, email) {
  email = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return { status: 400, error: 'Enter a valid email address.' };
  }

  const result = await pool.query(
    'SELECT id, email, email_verified, verification_required FROM users WHERE email = $1',
    [email]
  );

  const user = result.rows[0];

  if (user && user.verification_required && !user.email_verified) {
    try {
      // Enforce a transactional per-account cooldown across app instances.
      const issued = await issueVerification(pool, user.id, user.email, { enforceCooldown: true });
      if (!issued) {
        return {
          status: 200,
          success: true,
          message: 'If verification is required for this account, check your inbox or try again after a short wait.'
        };
      }
    } catch (error) {
      console.error('Verification resend failed:', error.message);
      return { status: 503, error: 'Email could not be sent. Please try again later.' };
    }
  }

  return {
    status: 200,
    success: true,
    message: 'If verification is required for this account, check your inbox or try again after a short wait.'
  };
}

async function login(pool, req, res, email, password) {
  const ip = getClientIp(req);
  let allowed;
  try {
    allowed = await checkLoginRate(pool, ip);
  } catch (error) {
    console.error('Login rate-limit service unavailable:', error.message);
    return { status: 503, error: 'Login service is temporarily unavailable. Please try again.' };
  }

  if (!allowed) {
    return { status: 429, error: 'Too many login attempts. Try again later.' };
  }

  email = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (typeof password !== 'string' || password.length > 128) {
    return { status: 401, error: 'Invalid email or password.' };
  }

  const result = await pool.query(
    'SELECT id, email, password_hash, email_verified, verification_required FROM users WHERE email = $1',
    [email]
  );

  const user = result.rows[0];
  const valid = user ? await verifyPassword(password, user.password_hash) : false;

  if (!valid) {
    return { status: 401, error: 'Invalid email or password.' };
  }

  if (user.verification_required && !user.email_verified) {
    return {
      status: 403,
      error: 'Please verify your email before logging in.',
      verificationRequired: true
    };
  }

  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000);

  await pool.query(
    'INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
    [user.id, hashToken(token), expiresAt]
  );

  res.setHeader('Set-Cookie', makeCookie(token, SESSION_DAYS * 86400));

  return {
    status: 200,
    success: true,
    user: { id: user.id, email: user.email }
  };
}

async function currentUser(pool, req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token || !/^[a-f0-9]{64}$/i.test(token)) return null;

  const result = await pool.query(
    'SELECT u.id, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > NOW()',
    [hashToken(token)]
  );

  return result.rows[0] || null;
}

async function logout(pool, req, res) {
  const token = parseCookies(req)[COOKIE_NAME];

  if (token && /^[a-f0-9]{64}$/i.test(token)) {
    await pool.query(
      'DELETE FROM sessions WHERE token_hash = $1',
      [hashToken(token)]
    );
  }

  res.setHeader('Set-Cookie', clearCookie());
  return { status: 200, success: true };
}


const CLI_TOKEN_DAYS = 30;

function bearerToken(req) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer (sdv_[a-f0-9]{64})$/i);
  return match ? match[1] : null;
}

async function createCliToken(pool, user, label = 'Siddhi CLI') {
  if (!user || !user.id) throw new Error('Authenticated user is required.');
  const token = 'sdv_' + crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + CLI_TOKEN_DAYS * 86400000);
  const safeLabel = typeof label === 'string'
    ? label.trim().replace(/[\\r\\n\\t]/g, ' ').slice(0, 60) || 'Siddhi CLI'
    : 'Siddhi CLI';

  await pool.query(
    `INSERT INTO api_tokens (user_id, token_hash, token_prefix, label, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [user.id, hashToken(token), token.slice(0, 12), safeLabel, expiresAt]
  );

  return { token, expiresAt };
}

async function currentCliUser(pool, req) {
  const token = bearerToken(req);
  if (!token) return null;

  const result = await pool.query(
    `UPDATE api_tokens t
     SET last_used_at = NOW()
     FROM users u
     WHERE t.user_id = u.id
       AND t.token_hash = $1
       AND t.revoked_at IS NULL
       AND t.expires_at > NOW()
     RETURNING u.id, u.email, u.role, t.id AS token_id`,
    [hashToken(token)]
  );

  return result.rows[0] || null;
}

async function revokeCliToken(pool, req) {
  const token = bearerToken(req);
  if (!token) return { status: 401, success: false, error: 'A valid CLI bearer token is required.' };

  const result = await pool.query(
    `UPDATE api_tokens SET revoked_at = NOW()
     WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()
     RETURNING id`,
    [hashToken(token)]
  );

  return result.rowCount
    ? { status: 200, success: true }
    : { status: 401, success: false, error: 'CLI token is invalid, expired or already revoked.' };
}

module.exports = {
  smtpConfig,
  register,
  verifySmtpConfiguration,
  login,
  currentUser,
  logout,
  verifyEmail,
  resendVerification,
  createCliToken,
  currentCliUser,
  revokeCliToken
};
