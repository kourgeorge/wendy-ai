import { Router } from 'express';
import { runDailyCycle } from '../sim/daily-cycle.js';
import { limiter } from '../rate-limit.js';

/**
 * Development-only routes, mounted at /api/debug and ONLY when
 * `config.debug.nextDayButton` is set. There is no authentication here on
 * purpose — the whole point is a one-click button in the storefront — which is
 * exactly why it must stay off in production. See server/config.js.
 */
export function debugRoutes(config) {
  const router = Router();

  /**
   * Advance the machine by one day: charge rent, land deliveries, wake the
   * manager agent to restock/reprice/order, then summarize. `force` is used
   * because the point is to advance regardless of whether today's real cycle
   * has already run.
   *
   * This takes as long as the agent takes — typically 40-90 seconds.
   */
  router.post(
    '/next-day',
    limiter({
      max: 20,
      windowMs: 600_000,
      message: 'Give it a moment between days.',
    }),
    async (_req, res) => {
      try {
        const result = await runDailyCycle(config, { force: true, reason: 'debug' });

        if (result.skipped) {
          res.status(409).json({ error: `Cycle skipped: ${result.skipped}` });
          return;
        }

        res.json({
          day: result.day,
          balance: result.summary?.balance ?? null,
          units_in_machine: result.summary?.units_in_machine ?? null,
          deliveries_received: result.summary?.deliveries_received ?? 0,
          summary: result.manager?.summary ?? null,
          failed: result.manager?.failed ?? false,
        });
      } catch (error) {
        console.error(`[debug] next-day failed: ${error.message}`);
        res.status(500).json({ error: error.message });
      }
    }
  );

  return router;
}
