/**
 * What the machine remembers about each person.
 *
 * Conversations are threads that come and go; this is the layer underneath them.
 * Notes written here are injected into the concierge's system prompt every time
 * that customer talks to it, in any thread — so starting a new conversation
 * resets the argument but not the relationship.
 *
 * This is what turns it from a transactional interface into something that acts
 * like a coworker: it knows you skipped lunch last week, that you are on nights,
 * that you always buy the water and never the fizzy stuff.
 *
 * Locking: its own key, deliberately NOT the chat lock. The concierge holds the
 * chat lock while its tools run, and those tools write here — sharing the lock
 * would deadlock. Nothing acquires the chat lock while holding a memory lock, so
 * there is no cycle.
 */

import { join } from 'path';
import { STORE_DIR } from './paths.js';
import { readJSON, writeJSONAtomic, withLock } from './store.js';
import { ago } from './when.js';

const MAX_NOTES = 24;
const MAX_NOTE_LENGTH = 240;

function memoryFile(userId) {
  return join(STORE_DIR, 'memory', `${userId}.json`);
}

function lockKey(userId) {
  return `memory:${userId}`;
}

function empty(userId) {
  return { user_id: userId, next_id: 1, notes: [] };
}

export function readMemoryUnlocked(userId) {
  return readJSON(memoryFile(userId), empty(userId));
}

export async function readMemory(userId) {
  return withLock(lockKey(userId), () => readMemoryUnlocked(userId));
}

/**
 * Save one insight. Returns the stored note, or an error string.
 *
 * When memory is full the oldest note is dropped rather than refusing the write:
 * a machine that stops learning because it filled up would be worse than one
 * that gradually forgets the distant past.
 */
export async function remember(userId, note) {
  const text = String(note ?? '').replace(/\s+/g, ' ').trim();

  if (text.length < 3) return { ok: false, error: 'That note is too short to be useful.' };
  if (text.length > MAX_NOTE_LENGTH) {
    return {
      ok: false,
      error: `Keep notes under ${MAX_NOTE_LENGTH} characters — that was ${text.length}.`,
    };
  }

  return withLock(lockKey(userId), () => {
    const store = readMemoryUnlocked(userId);

    const duplicate = store.notes.find(
      existing => existing.note.toLowerCase() === text.toLowerCase()
    );
    if (duplicate) {
      return { ok: false, error: 'You already remember that, almost word for word.' };
    }

    const entry = { id: store.next_id++, note: text, at: new Date().toISOString() };
    store.notes.push(entry);

    let dropped = null;
    if (store.notes.length > MAX_NOTES) {
      dropped = store.notes.shift();
    }

    writeJSONAtomic(memoryFile(userId), store);
    return { ok: true, note: entry, dropped: dropped?.note ?? null, total: store.notes.length };
  });
}

export async function forget(userId, id) {
  return withLock(lockKey(userId), () => {
    const store = readMemoryUnlocked(userId);
    const index = store.notes.findIndex(note => note.id === Number(id));
    if (index === -1) return { ok: false, error: `No note with id ${id}.` };

    const [removed] = store.notes.splice(index, 1);
    writeJSONAtomic(memoryFile(userId), store);
    return { ok: true, removed: removed.note, total: store.notes.length };
  });
}

// ── Derived personalization (no LLM needed) ───────────────────────────────────

/**
 * What this customer actually buys, straight out of the ledger. Cheaper and more
 * reliable than asking the model to remember purchase counts, and it means the
 * machine can say "your usual" on the very first conversation.
 */
export function buyingHabits(machine, username) {
  const purchases = machine.finances.transactions.filter(
    entry => entry.payer === 'customer' && entry.username === username && entry.product
  );

  if (purchases.length === 0) return null;

  const counts = new Map();
  for (const entry of purchases) {
    counts.set(entry.product, (counts.get(entry.product) ?? 0) + 1);
  }

  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);

  return {
    total_purchases: purchases.length,
    favourites: ranked.slice(0, 3).map(([product, count]) => ({ product, count })),
    last_bought: purchases.at(-1).product,
    last_bought_at: purchases.at(-1).at,
  };
}

/** The block that goes into the concierge's system prompt. */
export function memoryForPrompt({ notes, habits, username }) {
  const lines = [];

  if (habits) {
    const usual = habits.favourites
      .map(f => `${f.product} (${f.count}x)`)
      .join(', ');
    lines.push(
      `They have bought ${habits.total_purchases} item${habits.total_purchases === 1 ? '' : 's'} from you. Most often: ${usual}. Last thing they took was ${habits.last_bought}, ${ago(habits.last_bought_at)}.`
    );
  } else {
    lines.push(`${username} has never actually bought anything from you.`);
  }

  if (notes.length > 0) {
    lines.push('');
    lines.push('Things you have chosen to remember about them:');
    for (const note of notes) {
      lines.push(`  [${note.id}] ${note.note} (noted ${ago(note.at)})`);
    }
  }

  return `WHAT YOU KNOW ABOUT ${username.toUpperCase()}
${lines.join('\n')}

Use this. Refer back to what they told you before, ask how the thing they mentioned turned out, notice when they are buying their usual or breaking a habit. Do not recite the list at them — just talk like someone who remembers.

When they tell you something worth knowing next time — their name for something, what they do, a project they are sweating, a preference, a running joke — call remember_about_customer. Keep notes short and specific and about THEM, not about what you gave them (concessions are tracked separately). Use forget_about_customer when something stops being true.${
    notes.length === 0
      ? '\nYou have no notes on them yet. If this conversation turns up anything worth keeping, write it down.'
      : ''
  }`;
}
