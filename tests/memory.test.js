/**
 * Saved conversations and per-customer memory.
 *
 * The property that matters: starting a new conversation resets the ARGUMENT but
 * not the RELATIONSHIP. Threads are separate; memory and the concession ledger
 * are not. If that ever inverts, a customer could escape "you already had a
 * freebie today" by opening a new thread, or the machine would forget someone
 * between visits and stop feeling like a coworker.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const storeDir = mkdtempSync(join(tmpdir(), 'vending-mem-'));
process.env.VENDING_STORE_DIR = storeDir;

const { conversationFile } = await import('../server/paths.js');
const { writeJSONAtomic } = await import('../server/store.js');
const { ensureStoreDirs } = await import('../server/store.js');
const conversations = await import('../server/conversations.js');
const memory = await import('../server/memory.js');

const USER = 7;

before(() => ensureStoreDirs());
beforeEach(() => {
  // Each test starts from no saved threads and no notes.
  writeJSONAtomic(conversationFile(USER), {
    user_id: USER,
    next_id: 1,
    active_id: null,
    conversations: [],
  });
  rmSync(join(storeDir, 'memory'), { recursive: true, force: true });
});
after(() => rmSync(storeDir, { recursive: true, force: true }));

/** Append a finished exchange the way the concierge does. */
function record(store, conversation, customerText, machineText) {
  const now = new Date().toISOString();
  conversation.messages.push(
    { role: 'customer', content: customerText, at: now },
    { role: 'machine', content: machineText, at: now }
  );
  conversation.last_at = now;
  conversation.title ??= conversations.deriveTitle(conversation.messages);
  conversations.writeStoreUnlocked(USER, store);
}

describe('conversations', () => {
  test('a customer with no history gets one thread created on demand', async () => {
    const opened = await conversations.readConversation(USER);
    assert.ok(opened, 'should not be null');
    assert.deepEqual(opened.messages, []);
    assert.equal(opened.title, 'New conversation');
  });

  test('the thread a new customer is handed is one they can actually talk in', async () => {
    // A brand-new signup has no conversation file at all. The storefront is given
    // an id when it loads the empty thread, and sends that id back with the first
    // message — so a thread the read path invented but never persisted means that
    // first message is rejected as a conversation that no longer exists.
    const fresh = 4242;
    rmSync(conversationFile(fresh), { force: true });

    const opened = await conversations.readConversation(fresh);
    assert.deepEqual(opened.messages, []);

    const store = conversations.readStoreUnlocked(fresh);
    assert.ok(
      conversations.findConversationUnlocked(store, opened.id),
      'the id handed out on load must be on disk, or the first message has nowhere to go'
    );
  });

  test('threads are separate, and each replays only its own messages', async () => {
    const store = conversations.readStoreUnlocked(USER);
    const first = conversations.activeConversationUnlocked(store);
    record(store, first, 'Give me a discount on the water', 'No.');

    const second = await conversations.startConversation(USER);
    assert.notEqual(second.id, first.id, 'a new thread is a new id');

    const reopened = await conversations.readConversation(USER, second.id);
    assert.deepEqual(reopened.messages, [], 'the new thread starts empty');

    const original = await conversations.readConversation(USER, first.id);
    assert.equal(original.messages.length, 2, 'the old thread still has its history');
    assert.match(original.title, /discount on the water/i, 'titled from what was said');
  });

  test('clicking new twice does not pile up blank threads', async () => {
    const first = await conversations.startConversation(USER);
    const second = await conversations.startConversation(USER);

    assert.equal(second.id, first.id, 'an unused thread is reused');
    assert.equal(second.reused, true);

    const all = await conversations.listConversations(USER);
    assert.equal(all.length, 1);
  });

  test('an older thread can be reopened and becomes active', async () => {
    const store = conversations.readStoreUnlocked(USER);
    const first = conversations.activeConversationUnlocked(store);
    record(store, first, 'First conversation', 'Mm.');

    const second = await conversations.startConversation(USER);
    const back = await conversations.selectConversation(USER, first.id);

    assert.equal(back.id, first.id);
    assert.equal(back.active, true);
    assert.equal(back.messages.length, 2, 'its history comes back with it');

    const list = await conversations.listConversations(USER);
    assert.equal(list.find(c => c.id === second.id).active, false);
  });

  test('deleting a thread leaves the customer with a usable one', async () => {
    const store = conversations.readStoreUnlocked(USER);
    const only = conversations.activeConversationUnlocked(store);
    record(store, only, 'Delete me', 'Fine.');

    assert.equal(await conversations.deleteConversation(USER, only.id), true);
    assert.equal(await conversations.deleteConversation(USER, only.id), false, 'idempotent');

    const opened = await conversations.readConversation(USER);
    assert.deepEqual(opened.messages, [], 'a fresh thread is created to talk in');
  });

  test('the single-thread format from before threads existed is migrated', () => {
    // The original shape: one conversation per user, messages at the top level.
    writeJSONAtomic(conversationFile(USER), {
      user_id: USER,
      messages: [
        { role: 'customer', content: 'Legacy message', at: '2026-01-01T00:00:00.000Z' },
        { role: 'machine', content: 'Legacy reply', at: '2026-01-01T00:00:01.000Z' },
      ],
    });

    const store = conversations.readStoreUnlocked(USER);
    assert.equal(store.conversations.length, 1, 'the old history survives as one thread');
    assert.equal(store.conversations[0].messages.length, 2);
    assert.equal(store.active_id, 1, 'and it is the active one');
    assert.match(store.conversations[0].title, /Legacy message/);
  });

  test('the thread list is bounded, and never drops the active thread', async () => {
    // Create far more threads than the cap, each with content so none are reused.
    for (let i = 0; i < 30; i++) {
      const store = conversations.readStoreUnlocked(USER);
      const current = conversations.activeConversationUnlocked(store);
      record(store, current, `Thread ${i}`, 'Noted.');
      await conversations.startConversation(USER);
    }

    const list = await conversations.listConversations(USER);
    assert.ok(list.length <= 20, `expected at most 20 threads, got ${list.length}`);
    assert.equal(list.filter(c => c.active).length, 1, 'exactly one active thread survives');
  });
});

describe('memory', () => {
  test('a note is saved and read back', async () => {
    const saved = await memory.remember(USER, 'Works nights on the fourth floor');
    assert.equal(saved.ok, true);

    const held = await memory.readMemory(USER);
    assert.equal(held.notes.length, 1);
    assert.match(held.notes[0].note, /fourth floor/);
  });

  test('memory survives starting a new conversation', async () => {
    await memory.remember(USER, 'Only drinks water');

    const store = conversations.readStoreUnlocked(USER);
    record(store, conversations.activeConversationUnlocked(store), 'Hello', 'Hi.');
    await conversations.startConversation(USER);

    const held = await memory.readMemory(USER);
    assert.equal(held.notes.length, 1, 'a new thread must not wipe what it knows about you');
  });

  test('near-duplicate notes are refused rather than accumulating', async () => {
    await memory.remember(USER, 'Prefers water');
    const again = await memory.remember(USER, 'prefers WATER');

    assert.equal(again.ok, false);
    assert.match(again.error, /already remember/i);
  });

  test('junk and overlong notes are refused', async () => {
    assert.equal((await memory.remember(USER, 'ok')).ok, false);
    assert.equal((await memory.remember(USER, '   ')).ok, false);
    assert.equal((await memory.remember(USER, 'x'.repeat(400))).ok, false);
  });

  test('memory is bounded, and forgets the oldest rather than refusing to learn', async () => {
    for (let i = 0; i < 40; i++) {
      await memory.remember(USER, `Fact number ${i} about this person`);
    }

    const held = await memory.readMemory(USER);
    assert.ok(held.notes.length <= 24, `expected at most 24 notes, got ${held.notes.length}`);
    assert.match(
      held.notes.at(-1).note,
      /Fact number 39/,
      'the most recent insight is always kept'
    );
    assert.ok(
      !held.notes.some(n => /Fact number 0 /.test(n.note)),
      'the distant past is what gets dropped'
    );
  });

  test('a note can be forgotten by id', async () => {
    const saved = await memory.remember(USER, 'Hates the cookies');
    const gone = await memory.forget(USER, saved.note.id);

    assert.equal(gone.ok, true);
    assert.equal((await memory.readMemory(USER)).notes.length, 0);
    assert.equal((await memory.forget(USER, saved.note.id)).ok, false, 'already gone');
  });

  test('buying habits are derived from the ledger, not from what it remembers', () => {
    const machine = {
      finances: {
        transactions: [
          { payer: 'customer', username: 'dana', product: 'Bottled Water', at: 'a' },
          { payer: 'customer', username: 'dana', product: 'Bottled Water', at: 'b' },
          { payer: 'customer', username: 'dana', product: 'Chips', at: 'c' },
          { payer: 'passerby', product: 'Coca-Cola', at: 'd' },
          { payer: 'customer', username: 'someone-else', product: 'Gum', at: 'e' },
        ],
      },
    };

    const habits = memory.buyingHabits(machine, 'dana');
    assert.equal(habits.total_purchases, 3, 'only their own logged-in purchases count');
    assert.equal(habits.favourites[0].product, 'Bottled Water');
    assert.equal(habits.favourites[0].count, 2);
    assert.equal(habits.last_bought, 'Chips');

    assert.equal(memory.buyingHabits(machine, 'nobody'), null, 'no history means no habits');
  });

  test('the prompt block names the person and invites it to keep notes', () => {
    const block = memory.memoryForPrompt({
      notes: [{ id: 1, note: 'Works nights' }],
      habits: {
        total_purchases: 3,
        favourites: [{ product: 'Bottled Water', count: 2 }],
        last_bought: 'Chips',
      },
      username: 'dana',
    });

    assert.match(block, /DANA/, 'addressed to this specific person');
    assert.match(block, /Works nights/, 'includes the notes');
    assert.match(block, /Bottled Water \(2x\)/, 'and what they actually buy');
    assert.match(block, /remember_about_customer/, 'tells it how to save more');
    assert.match(block, /Do not recite the list/, 'and not to read the notes aloud');
  });

  test('with no notes at all it still tells the machine to start paying attention', () => {
    const block = memory.memoryForPrompt({ notes: [], habits: null, username: 'newbie' });
    assert.match(block, /never actually bought anything/);
    assert.match(block, /no notes on them yet/i);
  });
});
