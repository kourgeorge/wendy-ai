/**
 * The machine's message board.
 *
 * The manager posts messages throughout the day — promotions, mood updates,
 * commentary on sales, dramatic pleas for survival. Each is a short first-person
 * voice note stored in a flat JSON list, newest first on the UI.
 *
 * Kept separate from the event feed (which is operational audit trail) and the
 * daily_message screen ticker (which is a single sentence). Broadcasts are
 * longer-lived personality content — they are the machine being a coworker.
 *
 * Writes use the same writeJSONAtomic discipline as the rest of the store.
 * Reads are unlocked (safe: single-writer Node process, no partial JSON risk
 * with atomic writes). The manager calls appendBroadcast from its tool, which
 * uses mutate() for locking.
 */

import { readJSON, writeJSONAtomic, withLock } from './store.js';
import { BROADCASTS_FILE } from './paths.js';

const LOCK_KEY = 'broadcasts';
const MAX_BROADCASTS = 50;

function empty() {
  return { next_id: 1, messages: [] };
}

export function readBroadcastsSync() {
  return readJSON(BROADCASTS_FILE, empty());
}

export async function readBroadcasts() {
  return withLock(LOCK_KEY, () => readBroadcastsSync());
}

/**
 * Append a broadcast message from the machine.
 *
 * `kind` is one of: 'promotion', 'mood', 'news', 'plea' — used by the UI to
 * pick an icon and colour. Defaults to 'news' for unknown values.
 */
export async function appendBroadcast({ message, kind = 'news', day }) {
  const VALID_KINDS = ['promotion', 'mood', 'news', 'plea'];
  const safeKind = VALID_KINDS.includes(kind) ? kind : 'news';

  return withLock(LOCK_KEY, () => {
    const store = readBroadcastsSync();

    const entry = {
      id: store.next_id++,
      message: String(message).trim().slice(0, 280),
      kind: safeKind,
      day: day ?? null,
      at: new Date().toISOString(),
    };

    store.messages.push(entry);

    // Keep only the most recent MAX_BROADCASTS so the file stays small.
    if (store.messages.length > MAX_BROADCASTS) {
      store.messages = store.messages.slice(-MAX_BROADCASTS);
    }

    writeJSONAtomic(BROADCASTS_FILE, store);
    return entry;
  });
}

/**
 * The N most recent broadcasts, newest first. Called by the /api/broadcasts
 * route and by the UI's poll hook.
 */
export function recentBroadcasts(limit = 20) {
  const store = readBroadcastsSync();
  return store.messages.slice(-limit).reverse();
}
