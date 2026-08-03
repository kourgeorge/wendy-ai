/**
 * The store: JSON files on disk, with a single-writer discipline.
 *
 * Three invariants make this safe under concurrent HTTP requests plus the daily cycle:
 *
 *  1. Every read-modify-write goes through `mutate()` or `transact()`, which hold an
 *     async mutex. Node is single-threaded but `await` yields, so without this two
 *     overlapping purchases could both read the same balance and double-spend.
 *  2. There is exactly ONE lock for all store writes, not one per file. A purchase
 *     touches both machine.json and users.json; per-file locks would let two
 *     operations grab them in opposite orders and deadlock. Traffic here is tiny
 *     (it's a vending machine), so global serialization costs nothing and removes
 *     the entire class of bug.
 *  3. Writes are atomic: serialize to a temp file, then rename. A crash mid-write
 *     leaves the previous good file rather than truncated JSON.
 *
 * Because the lock is not re-entrant, code running inside `mutate`/`transact` must
 * use the supplied handles and never call `mutate`/`read` again — that would deadlock.
 */

import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  mkdirSync,
  appendFileSync,
} from 'fs';
import { dirname } from 'path';
import { EVENTS_FILE, STORE_DIR, CONVERSATIONS_DIR } from './paths.js';

// ── Locking ────────────────────────────────────────────────────────────────────

/** path -> promise that settles when the current holder is done */
const locks = new Map();

/**
 * Run `fn` with exclusive access to `key`. Calls queue in arrival order.
 * A rejecting `fn` releases the lock and does not poison the queue.
 */
export function withLock(key, fn) {
  const previous = locks.get(key) ?? Promise.resolve();
  // Run after the previous holder settles, whether it resolved or rejected.
  const result = previous.then(fn, fn);
  // The queue tail must never reject, or the next waiter would inherit the failure.
  locks.set(
    key,
    result.then(
      () => {},
      () => {}
    )
  );
  return result;
}

// ── Raw file access ────────────────────────────────────────────────────────────

function ensureDir(path) {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

export function readJSON(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  const raw = readFileSync(path, 'utf-8').trim();
  if (!raw) return fallback;
  return JSON.parse(raw);
}

function writeTempFile(path, data) {
  ensureDir(path);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  return tmp;
}

/** Serialize to a sibling temp file, then rename over the target. */
export function writeJSONAtomic(path, data) {
  renameSync(writeTempFile(path, data), path);
}

// ── Guarded read-modify-write ──────────────────────────────────────────────────

/** The one and only write lock. See invariant 2 above. */
const STORE_LOCK = 'store';

/**
 * Read `path`, hand the parsed value to `fn`, then write it back — all under lock.
 *
 * `fn` may be async and mutates the object in place. Its return value is passed
 * through to the caller. If it throws, nothing is written.
 *
 * Convention for callers: validate everything *before* mutating anything, so a
 * rejected operation leaves no partial changes behind.
 */
export async function mutate(path, fn, fallback = null) {
  return withLock(STORE_LOCK, async () => {
    const data = readJSON(path, fallback);
    const result = await fn(data);
    writeJSONAtomic(path, data);
    return result;
  });
}

/** Read under the same lock, so you never observe a half-applied mutation. */
export async function read(path, fallback = null) {
  return withLock(STORE_LOCK, () => readJSON(path, fallback));
}

/**
 * Run a transaction spanning several files. `fn` receives a handle:
 *
 *   load(path, fallback) — read a file (cached for the duration of the transaction)
 *   save(path)           — mark a loaded file to be written when `fn` resolves
 *
 * Nothing is written until `fn` resolves, so throwing aborts the whole transaction
 * and leaves every file untouched. This is what makes a purchase all-or-nothing
 * across machine.json and users.json.
 */
export async function transact(fn) {
  return withLock(STORE_LOCK, async () => {
    const loaded = new Map();
    const dirty = new Set();

    const handle = {
      load(path, fallback = null) {
        if (!loaded.has(path)) loaded.set(path, readJSON(path, fallback));
        return loaded.get(path);
      },
      save(path) {
        if (!loaded.has(path)) {
          throw new Error(`transact: cannot save ${path} before loading it`);
        }
        dirty.add(path);
      },
    };

    const result = await fn(handle);

    // Commit only after fn resolved without throwing. Serialize every file first,
    // then rename them all: renames are the only failure-visible step, so doing
    // them back-to-back keeps the window where files could disagree as small as
    // this design allows without a real transaction log.
    const staged = [...dirty].map(path => [writeTempFile(path, loaded.get(path)), path]);
    for (const [tmp, path] of staged) renameSync(tmp, path);

    return result;
  });
}

// ── Public event feed ──────────────────────────────────────────────────────────

export function ensureStoreDirs() {
  for (const dir of [STORE_DIR, CONVERSATIONS_DIR]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
}

/**
 * Append to the public activity feed. Append-only JSONL: cheap, ordered, and
 * safe to write without the mutex since each line is a single atomic append.
 */
export function appendEvent(type, detail = {}) {
  ensureStoreDirs();
  const event = { at: new Date().toISOString(), type, ...detail };
  appendFileSync(EVENTS_FILE, `${JSON.stringify(event)}\n`, 'utf-8');
  return event;
}

export function readEvents(limit = 100) {
  if (!existsSync(EVENTS_FILE)) return [];
  const lines = readFileSync(EVENTS_FILE, 'utf-8').trim().split('\n').filter(Boolean);
  return lines
    .slice(-limit)
    .map(line => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .reverse();
}

// ── Money ─────────────────────────────────────────────────────────────────────

/** Round to cents. Play money is stored as a float, so normalize after arithmetic. */
export function money(value) {
  return Math.round(value * 100) / 100;
}
