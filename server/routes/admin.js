import { Router } from 'express';
import { timingSafeEqual } from 'crypto';
import { runDailyCycle, runTrickle } from '../sim/daily-cycle.js';

/**
 * Operator-only endpoints, mounted at /api/admin only when `config.admin.token`
 * is set. Used for triggering a cycle by hand instead of waiting for the small
 * hours — mostly during development and verification.
 *
 * Mount this on its own path prefix, never on /api: the token gate below is
 * router-wide middleware and would reject every other API route.
 */
export function adminRoutes(config) {
  const router = Router();
  const expected = Buffer.from(config.admin.token);

  router.use((req, res, next) => {
    const given = Buffer.from(String(req.headers['x-admin-token'] ?? ''));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    next();
  });

  router.post('/run-cycle', async (req, res) => {
    const force = req.body?.force === true;
    try {
      const result = await runDailyCycle(config, { force, reason: 'manual' });
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.post('/run-trickle', async (_req, res) => {
    try {
      res.json((await runTrickle(config)) ?? { skipped: 'machine not open yet' });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  return router;
}
