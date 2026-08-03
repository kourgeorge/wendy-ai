import { Router } from 'express';
import { recentBroadcasts } from '../broadcasts.js';

/**
 * The machine's message board — publicly readable, written only by the agent.
 *
 * Mounted at /api alongside the other machine routes.
 */
export function broadcastRoutes() {
  const router = Router();

  router.get('/broadcasts', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 20, 50);
    res.json(recentBroadcasts(limit));
  });

  return router;
}
