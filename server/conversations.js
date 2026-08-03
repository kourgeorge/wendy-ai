/**
 * Saved conversations, one file per customer holding many threads.
 *
 * A customer can start a fresh conversation at any time and go back to an old
 * one. Only the ACTIVE thread is replayed to the concierge, so starting a new
 * one gives it a clean slate to argue with — but note what that does not reset:
 * the concession ledger, purchase history and any discount they hold all live in
 * the store, and `look_up_customer` surfaces them. So a customer cannot escape
 * "you already had a freebie today" by opening a new thread.
 *
 * Locking: everything here is keyed on `chatLock(userId)`, the same lock the
 * concierge run holds. The lock is NOT re-entrant, so functions come in pairs —
 * a locked version for routes, and a raw `*Unlocked` version for code already
 * inside the lock (i.e. the concierge itself).
 */

import { conversationFile } from './paths.js';
import { readJSON, writeJSONAtomic, withLock } from './store.js';

const MAX_CONVERSATIONS = 20;
const MAX_MESSAGES = 200;
const TITLE_LENGTH = 48;

export function chatLock(userId) {
  return `chat:${userId}`;
}

function emptyStore(userId) {
  return { user_id: userId, next_id: 1, active_id: null, conversations: [] };
}

// ── Raw access (caller must already hold the lock) ─────────────────────────────

export function readStoreUnlocked(userId) {
  const store = readJSON(conversationFile(userId), null);
  if (!store) return emptyStore(userId);

  // Migrate the original single-thread shape: { user_id, messages: [] }.
  if (Array.isArray(store.messages)) {
    const migrated = emptyStore(userId);
    if (store.messages.length > 0) {
      migrated.conversations.push({
        id: 1,
        title: deriveTitle(store.messages),
        started_at: store.messages[0]?.at ?? new Date().toISOString(),
        last_at: store.messages.at(-1)?.at ?? new Date().toISOString(),
        messages: store.messages,
      });
      migrated.next_id = 2;
      migrated.active_id = 1;
    }
    return migrated;
  }

  return store;
}

export function writeStoreUnlocked(userId, store) {
  for (const conversation of store.conversations) {
    if (conversation.messages.length > MAX_MESSAGES) {
      conversation.messages = conversation.messages.slice(-MAX_MESSAGES);
    }
  }

  if (store.conversations.length > MAX_CONVERSATIONS) {
    // Drop the least recently used, but never the active one.
    const ordered = [...store.conversations].sort(
      (a, b) => (a.last_at ?? '').localeCompare(b.last_at ?? '')
    );
    const doomed = new Set();
    for (const conversation of ordered) {
      if (store.conversations.length - doomed.size <= MAX_CONVERSATIONS) break;
      if (conversation.id !== store.active_id) doomed.add(conversation.id);
    }
    store.conversations = store.conversations.filter(c => !doomed.has(c.id));
  }

  writeJSONAtomic(conversationFile(userId), store);
}

function newConversation(store) {
  const now = new Date().toISOString();
  const conversation = {
    id: store.next_id++,
    title: null,
    started_at: now,
    last_at: now,
    messages: [],
  };
  store.conversations.push(conversation);
  store.active_id = conversation.id;
  return conversation;
}

/**
 * The thread the customer is currently in, creating one if they have none.
 * Does not write — the caller decides when to persist.
 */
export function activeConversationUnlocked(store) {
  const existing = store.conversations.find(c => c.id === store.active_id);
  if (existing) return existing;

  const mostRecent = [...store.conversations].sort((a, b) =>
    (b.last_at ?? '').localeCompare(a.last_at ?? '')
  )[0];

  if (mostRecent) {
    store.active_id = mostRecent.id;
    return mostRecent;
  }
  return newConversation(store);
}

export function findConversationUnlocked(store, id) {
  return store.conversations.find(c => c.id === Number(id)) ?? null;
}

/** First thing the customer said, as a label for the thread list. */
export function deriveTitle(messages) {
  const first = messages.find(m => m.role === 'customer');
  if (!first) return null;
  const text = first.content.replace(/\s+/g, ' ').trim();
  return text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH - 1)}…` : text;
}

export function summarize(conversation, activeId) {
  return {
    id: conversation.id,
    title: conversation.title ?? deriveTitle(conversation.messages) ?? 'New conversation',
    started_at: conversation.started_at,
    last_at: conversation.last_at,
    message_count: conversation.messages.length,
    active: conversation.id === activeId,
  };
}

// ── Locked access (for routes) ────────────────────────────────────────────────

/** All of a customer's threads, newest activity first. */
export async function listConversations(userId) {
  return withLock(chatLock(userId), () => {
    const store = readStoreUnlocked(userId);
    return store.conversations
      .map(c => summarize(c, store.active_id))
      .sort((a, b) => (b.last_at ?? '').localeCompare(a.last_at ?? ''));
  });
}

/** Read one thread's messages. Pass no id for whichever is active. */
export async function readConversation(userId, id = null) {
  return withLock(chatLock(userId), () => {
    const store = readStoreUnlocked(userId);

    if (id != null) {
      const conversation = findConversationUnlocked(store, id);
      if (!conversation) return null;
      return {
        ...summarize(conversation, store.active_id),
        messages: conversation.messages,
      };
    }

    // Resolving the active thread is not purely a read: for a customer with no
    // history it creates one, and for a dangling `active_id` it moves onto the
    // most recent. Either way the caller is handed an id it will send back with
    // its next message, so the change has to be on disk before we return — an
    // unpersisted thread would not be there to find, and the concierge would
    // reject the customer's first message as a conversation that never existed.
    const wasActive = store.active_id;
    const conversation = activeConversationUnlocked(store);
    if (store.active_id !== wasActive) writeStoreUnlocked(userId, store);

    return {
      ...summarize(conversation, store.active_id),
      messages: conversation.messages,
    };
  });
}

/**
 * Start a fresh thread and make it active.
 *
 * If the current thread is still empty there is nothing to start — reuse it,
 * so repeatedly clicking "new" cannot pile up blank conversations.
 */
export async function startConversation(userId) {
  return withLock(chatLock(userId), () => {
    const store = readStoreUnlocked(userId);
    const current = store.conversations.find(c => c.id === store.active_id);

    if (current && current.messages.length === 0) {
      return { ...summarize(current, store.active_id), messages: [], reused: true };
    }

    const conversation = newConversation(store);
    writeStoreUnlocked(userId, store);
    return { ...summarize(conversation, store.active_id), messages: [] };
  });
}

/** Switch which thread is active. */
export async function selectConversation(userId, id) {
  return withLock(chatLock(userId), () => {
    const store = readStoreUnlocked(userId);
    const conversation = findConversationUnlocked(store, id);
    if (!conversation) return null;

    store.active_id = conversation.id;
    writeStoreUnlocked(userId, store);
    return { ...summarize(conversation, store.active_id), messages: conversation.messages };
  });
}

export async function deleteConversation(userId, id) {
  return withLock(chatLock(userId), () => {
    const store = readStoreUnlocked(userId);
    const conversation = findConversationUnlocked(store, id);
    if (!conversation) return false;

    store.conversations = store.conversations.filter(c => c.id !== conversation.id);
    if (store.active_id === conversation.id) {
      store.active_id = store.conversations.length > 0 ? activeConversationUnlocked(store).id : null;
    }
    writeStoreUnlocked(userId, store);
    return true;
  });
}
