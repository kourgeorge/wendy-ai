import { Router } from 'express';
import { MACHINE_FILE, GRANTS_FILE, USERS_FILE } from '../paths.js';
import { read, readEvents } from '../store.js';
import { newGrants, newUsers } from '../schema.js';
import { recentGrants } from '../grants.js';
import { readMemory } from '../memory.js';
import { requireUser } from '../auth.js';
import { computeSocialScore } from '../social-score.js';

export function feedRoutes() {
  const router = Router();

  /** Public activity: purchases, gifts, discounts, deliveries, cycle summaries. */
  router.get('/feed', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 60, 200);
    res.json(readEvents(limit));
  });

  /**
   * Every concession the agent has made. Public on purpose — if you talk the
   * machine into something, everyone gets to see it.
   */
  router.get('/grants', async (_req, res) => {
    const grants = await read(GRANTS_FILE, newGrants());
    res.json(recentGrants(grants, 40));
  });

  /** The ledger, newest first. */
  router.get('/ledger', async (req, res) => {
    const machine = await read(MACHINE_FILE);
    if (!machine) {
      res.status(503).json({ error: 'Machine is still starting up.' });
      return;
    }
    const limit = Math.min(Number(req.query.limit) || 80, 300);
    res.json(machine.finances.transactions.slice(-limit).reverse());
  });

  /** Per-day history, for the chart. */
  router.get('/history', async (_req, res) => {
    const machine = await read(MACHINE_FILE);
    if (!machine) {
      res.status(503).json({ error: 'Machine is still starting up.' });
      return;
    }
    res.json(machine.day_summaries ?? []);
  });

  /** What the manager did on its last run, and what it is waiting to act on. */
  router.get('/agent', async (_req, res) => {
    const machine = await read(MACHINE_FILE);
    if (!machine) {
      res.status(503).json({ error: 'Machine is still starting up.' });
      return;
    }
    res.json({
      last_cycle: machine.last_cycle ?? null,
      policy_notes: machine.policy_notes ?? [],
      pending_requests: machine.pending_requests ?? [],
    });
  });

  /**
   * What the machine remembers about you. Visible on purpose: if it is keeping
   * notes on a person, that person gets to read them.
   */
  router.get('/memory', requireUser, async (req, res) => {
    const memory = await readMemory(req.userId);
    res.json({ notes: memory.notes });
  });

  /**
   * Social leaderboard — all users ranked by social score.
   * Deliberately public: engagement is a public act.
   */
  router.get('/leaderboard', async (_req, res) => {
    const [users, grants] = await Promise.all([
      read(USERS_FILE, newUsers()),
      read(GRANTS_FILE, newGrants()),
    ]);

    const ranked = users.users
      .map(u => {
        const social = computeSocialScore(grants, u.id);
        return {
          username: u.username,
          social_score: social.score,
          social_label: social.label,
          purchases: u.purchases ?? 0,
          total_spent: u.total_spent ?? 0,
          member_since: u.created_at,
        };
      })
      .sort((a, b) => b.social_score - a.social_score);

    res.json(ranked);
  });

  return router;
}
