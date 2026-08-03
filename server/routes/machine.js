import { Router } from 'express';
import { MACHINE_FILE, USERS_FILE, GRANTS_FILE } from '../paths.js';
import { transact, read, appendEvent, money } from '../store.js';
import { newUsers, newGrants, findSlot, loadProducts } from '../schema.js';
import {
  publicMachine,
  publicFinances,
  effectivePrice,
  sellUnit,
} from '../machine-ops.js';
import { budgetStatus } from '../grants.js';
import { computeMood } from '../mood.js';
import { isLotteryCard, loadLottery, drawPrize, recordDraw } from '../lottery.js';
import { requireUser, findUserById, publicUser, MIN_PASSWORD_LENGTH } from '../auth.js';
import { limiter } from '../rate-limit.js';
import { cycleStatus } from '../sim/daily-cycle.js';

export function machineRoutes(config) {
  const router = Router();
  const products = loadProducts();
  const lotteryTable = loadLottery();

  // The grid. Prices reflect the caller's personal discount when signed in.
  router.get('/machine', async (req, res) => {
    const machine = await read(MACHINE_FILE);
    if (!machine) {
      res.status(503).json({ error: 'Machine is still starting up.' });
      return;
    }
    const user = req.userId ? await findUserById(req.userId) : null;
    res.json(publicMachine(machine, products, user));
  });

  // Deliberately public: watching the balance move is half the fun.
  router.get('/finances', async (_req, res) => {
    const machine = await read(MACHINE_FILE);
    if (!machine) {
      res.status(503).json({ error: 'Machine is still starting up.' });
      return;
    }
    res.json(publicFinances(machine, products));
  });

  router.get('/status', async (_req, res) => {
    const [machine, grants] = [await read(MACHINE_FILE), await read(GRANTS_FILE, newGrants())];
    if (!machine) {
      res.status(503).json({ error: 'Machine is still starting up.' });
      return;
    }
    const cycle = cycleStatus(machine, config);
    res.json({
      day: machine.day,
      now: new Date().toISOString(),
      weather: machine.weather,
      cycle,
      out_of_service: cycle.in_progress,
      budgets: budgetStatus(grants, config),
      open_requests: (machine.pending_requests ?? []).filter(r => r.status === 'open').length,
      starting_credit: config.users.startingCredit,
      daily_credit: config.users.dailyCredit,
      max_credit: config.users.maxCredit,
      min_password_length: MIN_PASSWORD_LENGTH,
      mood: computeMood(machine, config),
      debug: { next_day: config.debug?.nextDayButton === true },
    });
  });

  /**
   * Buy one unit. All-or-nothing across machine.json and users.json:
   * everything is validated before anything is mutated, and `transact` only
   * commits once this callback resolves.
   */
  router.post(
    '/purchase',
    requireUser,
    limiter({
      max: 60,
      windowMs: 60_000,
      keyFn: req => `user:${req.userId}`,
      message: 'Too many purchases at once.',
    }),
    async (req, res) => {
      const row = Number(req.body?.row);
      const column = Number(req.body?.column);

      if (!Number.isInteger(row) || !Number.isInteger(column)) {
        res.status(400).json({ error: 'row and column are required.' });
        return;
      }

      const outcome = await transact(handle => {
        const machine = handle.load(MACHINE_FILE);
        const users = handle.load(USERS_FILE, newUsers());

        const user = users.users.find(u => u.id === req.userId);
        if (!user) return { error: 'Session no longer valid.', status: 401 };

        if (cycleStatus(machine, config).in_progress) {
          return { error: 'Machine is out of service while the manager is working.', status: 503 };
        }

        const slot = findSlot(machine, row, column);
        if (!slot || slot.quantity <= 0) {
          return { error: `Slot ${row}-${column} is empty.`, status: 409 };
        }

        const { price, discount } = effectivePrice(slot, user);

        if (money(user.credit) < price) {
          return {
            error: `Not enough credit. ${slot.product} costs $${price.toFixed(2)} and you have $${money(user.credit).toFixed(2)}.`,
            status: 402,
          };
        }

        // ── Past this line, everything must succeed. ──
        user.credit = money(user.credit - price);
        user.purchases = (user.purchases ?? 0) + 1;
        user.total_spent = money((user.total_spent ?? 0) + price);

        // A granted discount is single-use; spend it now.
        if (discount) {
          discount.used = true;
          discount.used_at = new Date().toISOString();
        }

        const sale = sellUnit(machine, slot, price, {
          payer: 'customer',
          username: user.username,
          note: `${user.username} bought ${slot.product}`,
        });

        /**
         * A lottery card is settled here, inside the same transaction as the sale:
         * the draw, the machine's payout and the winner's credit either all happen
         * or none of them do. The customer is told the result and nothing about the
         * odds — those are the house's business.
         */
        let lottery = null;
        if (isLotteryCard(sale.product)) {
          const card = recordDraw(machine, drawPrize(lotteryTable), {
            payer: 'customer',
            username: user.username,
            price: sale.price,
          });
          if (card.payout > 0) user.credit = money(user.credit + card.payout);
          lottery = card;
        }

        handle.save(MACHINE_FILE);
        handle.save(USERS_FILE);

        return {
          purchase: {
            product: sale.product,
            price: sale.price,
            row,
            column,
            discount_applied: discount ? discount.percent : null,
          },
          lottery,
          user: publicUser(user),
        };
      });

      if (outcome.error) {
        res.status(outcome.status ?? 400).json({ error: outcome.error });
        return;
      }

      appendEvent('purchase', {
        username: outcome.user.username,
        product: outcome.purchase.product,
        price: outcome.purchase.price,
        discount_percent: outcome.purchase.discount_applied,
      });

      // Wins are public — the odds are not. A losing card is nobody's news.
      if (outcome.lottery?.payout > 0) {
        appendEvent('lottery_win', {
          username: outcome.user.username,
          payout: outcome.lottery.payout,
          tier: outcome.lottery.tier,
          serial: outcome.lottery.serial,
        });
      }

      res.json(outcome);
    }
  );

  return router;
}
