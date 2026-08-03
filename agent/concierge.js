/**
 * The concierge: the machine's conversational self.
 *
 * Built fresh for each incoming message, with the acting user bound into its
 * customer tools by closure. Conversation history is persisted per user so an
 * argument can build across turns, but the tool authority is rebuilt from the
 * session cookie every time — nothing a customer says in the conversation can
 * change who the tools act on.
 */

import { Agent, run, user, assistant } from '@openai/agents';
import { MACHINE_FILE, GRANTS_FILE } from '../server/paths.js';
import { read, withLock } from '../server/store.js';
import { newGrants } from '../server/schema.js';
import { findUserById, publicUser, publicUserWithScore } from '../server/auth.js';
import {
  chatLock,
  readStoreUnlocked,
  writeStoreUnlocked,
  activeConversationUnlocked,
  findConversationUnlocked,
  deriveTitle,
  summarize,
} from '../server/conversations.js';
import { budgetStatus } from '../server/grants.js';
import { computeMood } from '../server/mood.js';
import { readMemory, buyingHabits } from '../server/memory.js';
import { configureAgentRuntime, extractUsage, finalText } from './model.js';
import { conciergeInstructions, wrapUserMessage } from './prompts.js';

import { viewMachine, getFinances } from './tools/business.js';
import {
  lookUpCustomer,
  grantDiscount,
  setPublicPrice,
  giftItem,
  grantCredit,
  requestStock,
  awardSocialCredit,
  rememberAboutCustomer,
  forgetAboutCustomer,
} from './tools/customer.js';

// ── The run ───────────────────────────────────────────────────────────────────

/**
 * Handle one customer message. Returns `{ reply, conversation, user }`.
 *
 * Serialized per user on the same lock the conversation store uses: a customer
 * cannot fire ten concurrent messages to race the concession caps, because their
 * own turns queue behind each other.
 *
 * `conversationId` selects which saved thread to continue; omitted means their
 * active one. Only that thread is replayed, so a new conversation is a clean
 * slate for the argument — though not for the concession ledger, which is global.
 */
export async function replyToCustomer({
  config,
  products,
  userRecord,
  message,
  conversationId = null,
}) {
  configureAgentRuntime(config);

  return withLock(chatLock(userRecord.id), async () => {
    const machine = await read(MACHINE_FILE);
    const grants = await read(GRANTS_FILE, newGrants());
    const memory = await readMemory(userRecord.id);
    const limits = config.limits.chat;

    const customer = publicUser(userRecord);
    const bound = { userId: userRecord.id };

    const agent = new Agent({
      name: 'vending_machine_concierge',
      model: config.agent.model,
      instructions: conciergeInstructions({
        config,
        machine,
        budgets: budgetStatus(grants, config),
        mood: computeMood(machine, config),
        memory: { notes: memory.notes, habits: buyingHabits(machine, userRecord.username) },
        // Its own past requests on this customer's behalf, newest last.
        requests: (machine.pending_requests ?? [])
          .filter(request => request.user_id === userRecord.id)
          .slice(-6),
        customer,
        productList: products.map(p => p.name).join(', '),
      }),
      tools: [
        viewMachine(products),
        getFinances(products),
        lookUpCustomer(config, bound),
        grantDiscount(config, products, bound),
        setPublicPrice(config, products, bound),
        giftItem(config, products, bound),
        grantCredit(config, bound),
        requestStock(config, products, bound),
        awardSocialCredit(config, bound),
        rememberAboutCustomer(bound),
        forgetAboutCustomer(bound),
      ],
    });

    const store = readStoreUnlocked(userRecord.id);
    const conversation =
      conversationId == null
        ? activeConversationUnlocked(store)
        : findConversationUnlocked(store, conversationId);

    if (!conversation) {
      throw Object.assign(new Error('That conversation no longer exists.'), { status: 404 });
    }
    // Sending into an older thread brings it back to the front.
    store.active_id = conversation.id;

    /** Persist the thread, keeping its label and timestamp current. */
    const commit = () => {
      conversation.last_at = new Date().toISOString();
      conversation.title ??= deriveTitle(conversation.messages);
      writeStoreUnlocked(userRecord.id, store);
    };

    // Replay recent history from THIS thread only, then the new message wrapped
    // so its boundary — and its lack of authority — is unambiguous.
    const history = conversation.messages
      .slice(-limits.historyMessages)
      .map(entry =>
        entry.role === 'customer'
          ? user(wrapUserMessage(userRecord.username, entry.content))
          : assistant(entry.content)
      );

    const turns = [...history, user(wrapUserMessage(userRecord.username, message))];

    let reply;
    try {
      const result = await run(agent, turns, { maxTurns: limits.maxTurns });
      reply = finalText(result);
      if (!reply) {
        // The tools that ran have already taken effect, so do not re-run.
        console.warn(`[concierge] ${userRecord.username}: run produced no reply text`);
        reply = 'Right — noted. Anything else?';
      }
      const usage = extractUsage(result);
      console.log(
        `[concierge] ${userRecord.username} (thread ${conversation.id}): ` +
          `${usage.inputTokens} in / ${usage.outputTokens} out tokens`
      );
    } catch (error) {
      console.error(`[concierge] ${userRecord.username}: ${error.message}`);
      // Record the customer's message even on failure, so retrying doesn't lose it.
      conversation.messages.push({
        role: 'customer',
        content: message,
        at: new Date().toISOString(),
      });
      commit();
      throw error;
    }

    conversation.messages.push(
      { role: 'customer', content: message, at: new Date().toISOString() },
      { role: 'machine', content: reply, at: new Date().toISOString() }
    );
    commit();

    return {
      reply,
      conversation: summarize(conversation, store.active_id),
      user: await publicUserWithScore((await findUserById(userRecord.id)) ?? userRecord),
    };
  });
}
