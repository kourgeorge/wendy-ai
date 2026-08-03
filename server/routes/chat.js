import { Router } from 'express';
import { requireUser } from '../auth.js';
import { limiter } from '../rate-limit.js';
import { loadProducts } from '../schema.js';
import { replyToCustomer } from '../../agent/concierge.js';
import {
  listConversations,
  readConversation,
  startConversation,
  selectConversation,
  deleteConversation,
} from '../conversations.js';

export function chatRoutes(config) {
  const router = Router();
  const products = loadProducts();
  const limits = config.limits.chat;

  /** Every saved thread for this customer, newest activity first. */
  router.get('/conversations', requireUser, async (req, res) => {
    res.json({ conversations: await listConversations(req.userId) });
  });

  /** Start a fresh thread. Reuses the current one if it is still empty. */
  router.post('/conversations', requireUser, async (req, res) => {
    res.json({ conversation: await startConversation(req.userId) });
  });

  /** Open a saved thread and make it the active one. */
  router.post('/conversations/:id/select', requireUser, async (req, res) => {
    const conversation = await selectConversation(req.userId, req.params.id);
    if (!conversation) {
      res.status(404).json({ error: 'No such conversation.' });
      return;
    }
    res.json({ conversation });
  });

  router.delete('/conversations/:id', requireUser, async (req, res) => {
    const removed = await deleteConversation(req.userId, req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'No such conversation.' });
      return;
    }
    res.json({ ok: true });
  });

  /** Messages in one thread. Omit `conversation` for the active one. */
  router.get('/chat', requireUser, async (req, res) => {
    const conversation = await readConversation(req.userId, req.query.conversation ?? null);
    if (!conversation) {
      res.status(404).json({ error: 'No such conversation.' });
      return;
    }
    res.json(conversation);
  });

  router.post(
    '/chat',
    requireUser,
    limiter({
      max: limits.messagesPerUserPerHour,
      windowMs: 3_600_000,
      keyFn: req => `user:${req.userId}`,
      message: 'The machine needs a break. Try again in a bit.',
    }),
    async (req, res) => {
      const message = String(req.body?.message ?? '').trim();
      const conversationId = req.body?.conversation_id ?? null;

      if (!message) {
        res.status(400).json({ error: 'Say something.' });
        return;
      }
      if (message.length > limits.maxMessageChars) {
        res.status(400).json({
          error: `Keep it under ${limits.maxMessageChars} characters — that was ${message.length}.`,
        });
        return;
      }

      try {
        const result = await replyToCustomer({
          config,
          products,
          userRecord: req.user,
          message,
          conversationId,
        });
        res.json(result);
      } catch (error) {
        console.error(`[chat] ${error.message}`);
        res.status(error.status ?? 502).json({
          error:
            error.status === 404
              ? error.message
              : 'The machine is not responding right now. Try again in a moment.',
        });
      }
    }
  );

  return router;
}
