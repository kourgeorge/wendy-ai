/**
 * Accounts and sessions.
 *
 * Deliberately dependency-free: scrypt from node:crypto for password hashing,
 * and an HMAC-signed cookie for the session so there is no server-side session
 * table to keep in sync with the JSON store.
 */

import { randomBytes, scrypt, timingSafeEqual, createHmac } from 'crypto';
import { promisify } from 'util';
import { USERS_FILE, GRANTS_FILE } from './paths.js';
import { mutate, read, money, appendEvent } from './store.js';
import { computeSocialScore } from './social-score.js';
import { newUsers, newGrants, today } from './schema.js';

const scryptAsync = promisify(scrypt);
const KEY_LEN = 64;
const COOKIE_NAME = 'vend_session';

// ── Passwords ─────────────────────────────────────────────────────────────────

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const derived = await scryptAsync(password, salt, KEY_LEN);
  return { salt, hash: derived.toString('hex') };
}

async function verifyPassword(password, salt, expectedHash) {
  const { hash } = await hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ── Session cookie ────────────────────────────────────────────────────────────

function sign(value, secret) {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

function issueToken(userId, config) {
  const expires = Date.now() + config.session.ttlDays * 86_400_000;
  const payload = `${userId}.${expires}`;
  return `${payload}.${sign(payload, config.session.secret)}`;
}

function verifyToken(token, config) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [rawId, rawExpires, signature] = parts;
  const payload = `${rawId}.${rawExpires}`;
  const expected = sign(payload, config.session.secret);

  const given = Buffer.from(signature);
  const want = Buffer.from(expected);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;

  const expires = Number(rawExpires);
  if (!Number.isFinite(expires) || expires < Date.now()) return null;

  const userId = Number(rawId);
  return Number.isInteger(userId) ? userId : null;
}

/** Minimal cookie header parser — avoids pulling in cookie-parser. */
function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (key) out[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

export function setSessionCookie(res, userId, config) {
  const maxAge = config.session.ttlDays * 86_400;
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${issueToken(userId, config)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`
  );
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

// ── User records ──────────────────────────────────────────────────────────────

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,20}$/;

/**
 * Kept deliberately low: credit is play money, and the point of the site is that
 * people sign up quickly to go and argue with a vending machine. Login is still
 * rate-limited per IP, and passwords are scrypt-hashed with a per-user salt.
 */
export const MIN_PASSWORD_LENGTH = 6;

/** What a user is allowed to see about themselves. Never leaks salt or hash. */
export function publicUser(user, grants = null) {
  const social = grants ? computeSocialScore(grants, user.id) : null;
  return {
    id: user.id,
    username: user.username,
    credit: money(user.credit),
    created_at: user.created_at,
    purchases: user.purchases ?? 0,
    total_spent: money(user.total_spent ?? 0),
    /** Active per-user discount granted by the concierge, if any. */
    discount: user.discount ?? null,
    social_score: social?.score ?? null,
    social_label: social?.label ?? null,
  };
}

/**
 * publicUser enriched with a live social score.
 * Use in routes where the grants store is already loaded, or load it fresh.
 */
export async function publicUserWithScore(user) {
  const grants = await read(GRANTS_FILE, newGrants());
  return publicUser(user, grants);
}

export async function findUserById(userId) {
  const store = await read(USERS_FILE, newUsers());
  return store.users.find(u => u.id === userId) ?? null;
}

export async function createUser({ username, password, ip }, config) {
  if (!USERNAME_RE.test(username ?? '')) {
    return {
      ok: false,
      error: 'Username must be 3-20 characters, letters/numbers/underscore/dash only.',
    };
  }
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }

  const { salt, hash } = await hashPassword(password);

  return mutate(
    USERS_FILE,
    store => {
      const taken = store.users.some(
        u => u.username.toLowerCase() === username.toLowerCase()
      );
      if (taken) return { ok: false, error: 'That username is taken.' };

      // Light abuse brake: cap fresh accounts per IP per day so one person can't
      // farm signup credit to drain the machine.
      const date = today();
      const fromIp = store.users.filter(
        u => u.signup_ip === ip && u.created_at.slice(0, 10) === date
      ).length;
      if (fromIp >= config.users.maxAccountsPerIpPerDay) {
        return { ok: false, error: 'Too many accounts created from here today.' };
      }

      const user = {
        id: store.next_id++,
        username,
        pw_salt: salt,
        pw_hash: hash,
        credit: config.users.startingCredit,
        created_at: new Date().toISOString(),
        signup_ip: ip ?? null,
        purchases: 0,
        total_spent: 0,
        discount: null,
      };
      store.users.push(user);

      return { ok: true, user };
    },
    newUsers()
  ).then(result => {
    if (result.ok) {
      appendEvent('signup', { username: result.user.username });
    }
    return result;
  });
}

export async function authenticate(username, password) {
  const store = await read(USERS_FILE, newUsers());
  const user = store.users.find(
    u => u.username.toLowerCase() === String(username ?? '').toLowerCase()
  );

  // Always run a hash comparison so a missing user and a wrong password take
  // roughly the same time.
  const salt = user?.pw_salt ?? 'x'.repeat(32);
  const hash = user?.pw_hash ?? '0'.repeat(KEY_LEN * 2);
  const valid = await verifyPassword(String(password ?? ''), salt, hash);

  if (!user || !valid) return null;
  return user;
}

// ── Middleware ────────────────────────────────────────────────────────────────

/** Attaches `req.userId` when a valid session cookie is present. Never rejects. */
export function sessionMiddleware(config) {
  return (req, _res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    req.userId = verifyToken(cookies[COOKIE_NAME], config);
    next();
  };
}

/** Gate for routes that need a logged-in user. */
export async function requireUser(req, res, next) {
  if (!req.userId) {
    res.status(401).json({ error: 'Sign in to do that.' });
    return;
  }
  const user = await findUserById(req.userId);
  if (!user) {
    res.status(401).json({ error: 'Session no longer valid.' });
    return;
  }
  req.user = user;
  next();
}
