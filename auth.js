
'use strict';

const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);
const SESSION_DAYS = 7;
const COOKIE_NAME = 'devmate_session';
const MAX_LOGIN_ATTEMPTS = 10;
const loginAttempts = new Map();

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 64);
  return `${salt}:${hash.toString('hex')}`;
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
  return `${COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

function clearCookie() {
  return `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function checkLoginRate(ip) {
  const now = Date.now();

  for (const [key, entry] of loginAttempts) {
    if (now - entry.start > 15 * 60 * 1000) {
      loginAttempts.delete(key);
    }
  }
  // Bound memory use if requests arrive from many distinct source addresses.
  while (loginAttempts.size >= 10000 && !loginAttempts.has(ip)) {
    const oldestKey = loginAttempts.keys().next().value;
    if (oldestKey === undefined) break;
    loginAttempts.delete(oldestKey);
  }

  let entry = loginAttempts.get(ip);

  if (!entry || now - entry.start > 15 * 60 * 1000) {
    entry = { start: now, count: 0 };
  }

  entry.count++;
  loginAttempts.set(ip, entry);

  return entry.count <= MAX_LOGIN_ATTEMPTS;
}

async function register(pool, email, password) {
  email = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return { status: 400, error: 'Enter a valid email address.' };
  }

  if (typeof password !== 'string' ||
      password.length < 12 ||
      password.length > 128) {
    return { status: 400, error: 'Password must be 12 to 128 characters.' };
  }

  const passwordHash = await hashPassword(password);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const result = await client.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, created_at',
      [email, passwordHash]
    );

    await client.query(
      "INSERT INTO subscriptions (user_id, plan, status) VALUES ($1, 'free', 'inactive')",
      [result.rows[0].id]
    );

    await client.query('COMMIT');

    return { status: 201, success: true, user: result.rows[0] };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});

    if (error.code === '23505') {
      return { status: 409, error: 'An account with this email already exists.' };
    }

    throw error;
  } finally {
    client.release();
  }
}

async function login(pool, req, res, email, password) {
  const ip = req.socket.remoteAddress || 'unknown';

  if (!checkLoginRate(ip)) {
    return { status: 429, error: 'Too many login attempts. Try again later.' };
  }

  email = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (typeof password !== 'string' || password.length > 128) {
    return { status: 401, error: 'Invalid email or password.' };
  }

  const result = await pool.query(
    'SELECT id, email, password_hash FROM users WHERE email = $1',
    [email]
  );

  const user = result.rows[0];
  const valid = user
    ? await verifyPassword(password, user.password_hash)
    : false;

  if (!valid) {
    return { status: 401, error: 'Invalid email or password.' };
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
    `SELECT u.id, u.email, u.role
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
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
     WHERE token_hash = $1 AND revoked_at IS NULL
     RETURNING id`,
    [hashToken(token)]
  );

  return result.rowCount
    ? { status: 200, success: true }
    : { status: 401, success: false, error: 'CLI token is invalid, expired or already revoked.' };
}

module.exports = {
  register,
  login,
  currentUser,
  logout,
  createCliToken,
  currentCliUser,
  revokeCliToken
};
