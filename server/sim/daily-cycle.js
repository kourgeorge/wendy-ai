/**
 * The machine's clock.
 *
 * Two timers:
 *
 *   Daily cycle — once per real calendar day at `config.cycle.hourLocal`. This is
 *     the long-horizon beat: weather turns over, rent is charged, deliveries land,
 *     the manager agent reviews everything and acts, and the day is summarized.
 *
 *   Trickle — every `config.cycle.trickleMinutes`. Sells a slice of that day's
 *     simulated footfall so stock depletes gradually and the site has a pulse
 *     between daily cycles.
 *
 * Restart safety: the completed date is persisted as `machine.last_cycle_date`, so
 * a restart never re-runs a day that already ran, and a process that was down over
 * the cycle hour catches up on boot.
 */

import { MACHINE_FILE, GRANTS_FILE, USERS_FILE } from '../paths.js';
import { transact, read, appendEvent, money } from '../store.js';
import { today, loadProducts, loadSuppliers, addTransaction, netWorth, newGrants, newUsers } from '../schema.js';
import { nextWeather } from './weather.js';
import { processDeliveries } from './deliveries.js';
import { runSimulatedDemand, expectedDailyFootfall } from './customers.js';
import { concessionCost } from '../grants.js';
import { runManager } from '../../agent/manager.js';
import { appendBroadcast } from '../broadcasts.js';
import { computeMood } from '../mood.js';

/** Guards against a scheduled cycle and a manual trigger overlapping. */
let cycleInFlight = false;
const timers = [];

// ── Scheduling ────────────────────────────────────────────────────────────────

/** Next occurrence of the configured local hour, strictly in the future. */
export function nextCycleAt(config, from = new Date()) {
  const next = new Date(from);
  next.setHours(config.cycle.hourLocal, 0, 0, 0);
  if (next <= from) next.setDate(next.getDate() + 1);
  return next;
}

/** Shape shown in the UI as the "next restock run" countdown. */
export function cycleStatus(machine, config) {
  const next = nextCycleAt(config);
  return {
    hour_local: config.cycle.hourLocal,
    last_cycle_date: machine.last_cycle_date ?? null,
    ran_today: machine.last_cycle_date === today(),
    in_progress: cycleInFlight,
    next_run_at: next.toISOString(),
    seconds_until: Math.max(0, Math.round((next - new Date()) / 1000)),
  };
}

// ── The daily cycle ───────────────────────────────────────────────────────────

/**
 * Run one management cycle. Returns a summary, or `{ skipped }` when today's
 * cycle already ran (unless `force` is set).
 *
 * The store lock is taken in short bursts rather than held across the agent's
 * thinking time, so purchases and chat stay responsive while the manager works.
 */
export async function runDailyCycle(config, { force = false, reason = 'scheduled' } = {}) {
  if (cycleInFlight) return { skipped: 'a cycle is already running' };
  cycleInFlight = true;

  try {
    const products = loadProducts();
    const suppliers = loadSuppliers();
    const date = today();

    // ── Phase 1: open the day (locked, fast) ──
    const opening = await transact(handle => {
      const machine = handle.load(MACHINE_FILE);

      if (!force && machine.last_cycle_date === date) {
        return { skipped: `cycle already ran on ${date}` };
      }

      machine.out_of_service = true;

      // The first cycle operates day 1; later cycles begin a new day.
      if (machine.last_cycle_date !== null) machine.day += 1;

      machine.weather = nextWeather(machine);

      const fee = config.machine.dailyFee;
      if (fee > 0) {
        addTransaction(machine, 'expense', fee, `Daily location fee (day ${machine.day})`);
      }

      const deliveries = processDeliveries(machine);

      // Top up every user's credit for the new day, capped at maxCredit.
      const users = handle.load(USERS_FILE, newUsers());
      const { dailyCredit, maxCredit } = config.users;
      if (dailyCredit > 0) {
        let totalCreditIssued = 0;
        for (const user of users.users) {
          const before = user.credit;
          user.credit = money(Math.min(user.credit + dailyCredit, maxCredit));
          totalCreditIssued = money(totalCreditIssued + (user.credit - before));
        }
        handle.save(USERS_FILE);
        if (totalCreditIssued > 0) {
          addTransaction(machine, 'expense', totalCreditIssued, `Daily credit top-up for ${users.users.length} user(s) (day ${machine.day})`);
        }
      }

      // Claim the day now. If the agent call fails later, we still don't re-run
      // the fee and deliveries on a retry.
      machine.last_cycle_date = date;

      handle.save(MACHINE_FILE);
      return {
        day: machine.day,
        weather: machine.weather,
        fee,
        deliveries,
        balance: machine.finances.balance,
      };
    });

    if (opening.skipped) return { skipped: opening.skipped };

    appendEvent('day_started', {
      day: opening.day,
      weather: opening.weather,
      deliveries: opening.deliveries.length,
      reason,
    });
    for (const delivery of opening.deliveries) {
      appendEvent('delivery', { day: opening.day, summary: delivery.summary });
    }

    // ── Phase 2: the manager agent acts (unlocked; it takes its own locks) ──
    let managerResult;
    try {
      managerResult = await runManager({ config, products, suppliers, day: opening.day });
    } catch (error) {
      console.error(`[cycle] manager agent failed: ${error.message}`);
      managerResult = { summary: `The manager could not complete its review: ${error.message}`, failed: true };
    }

    // ── Phase 3: close the day (locked, fast) ──
    const closing = await transact(handle => {
      const machine = handle.load(MACHINE_FILE);
      const grants = handle.load(GRANTS_FILE, newGrants());

      machine.out_of_service = false;

      const summary = {
        day: machine.day,
        date,
        weather: machine.weather,
        balance: money(machine.finances.balance),
        net_worth: money(netWorth(machine, products)),
        total_revenue: money(machine.finances.total_revenue),
        total_expenses: money(machine.finances.total_expenses),
        profit: money(machine.finances.total_revenue - machine.finances.total_expenses),
        units_sold_total: machine.units_sold ?? 0,
        units_in_machine: machine.slots.reduce((s, x) => s + x.quantity, 0),
        units_in_storage: machine.storage.reduce((s, x) => s + x.quantity, 0),
        deliveries_received: opening.deliveries.length,
        concessions_cost: money(concessionCost(grants, date)),
        expected_footfall: Math.round(expectedDailyFootfall(machine, config)),
      };

      machine.day_summaries.push(summary);
      if (machine.day_summaries.length > 400) {
        machine.day_summaries = machine.day_summaries.slice(-365);
      }

      machine.last_cycle = {
        day: machine.day,
        date,
        at: new Date().toISOString(),
        reason,
        summary: managerResult.summary ?? null,
        actions: managerResult.actions ?? [],
        failed: managerResult.failed ?? false,
      };

      handle.save(MACHINE_FILE);
      return summary;
    });

    appendEvent('cycle_complete', {
      day: closing.day,
      balance: closing.balance,
      summary: managerResult.summary ?? null,
    });

    if (closing.balance < config.machine.lowBalanceThreshold) {
      appendEvent('low_balance', {
        day: closing.day,
        balance: closing.balance,
        threshold: config.machine.lowBalanceThreshold,
      });
    }

    return { day: closing.day, summary: closing, manager: managerResult };
  } finally {
    if (cycleInFlight) {
      await transact(handle => {
        const machine = handle.load(MACHINE_FILE);
        if (machine?.out_of_service) {
          machine.out_of_service = false;
          handle.save(MACHINE_FILE);
        }
      });
    }
    cycleInFlight = false;
  }
}

// ── The trickle ───────────────────────────────────────────────────────────────

/** Sell a slice of today's simulated footfall. */
export async function runTrickle(config) {
  const products = loadProducts();
  const portion = config.cycle.trickleMinutes / 1440;

  const machineSnapshotBefore = await read(MACHINE_FILE);

  const result = await transact(handle => {
    const machine = handle.load(MACHINE_FILE);
    if (!machine || machine.last_cycle_date === null) {
      return null; // machine hasn't opened for business yet
    }
    const demand = runSimulatedDemand(machine, products, config, portion);
    if (demand.units_sold === 0 && demand.lost_to_price === 0) return demand;

    handle.save(MACHINE_FILE);
    return demand;
  });

  if (result?.units_sold > 0) {
    appendEvent('passersby', {
      units: result.units_sold,
      revenue: money(result.revenue),
      lottery_cards: result.lottery_cards ?? 0,
      lottery_paid_out: money(result.lottery_paid_out ?? 0),
    });
  }

  // Fire reactive broadcasts when the trickle reveals something worth shouting about.
  if (machineSnapshotBefore) {
    const machineAfter = await read(MACHINE_FILE);
    if (machineAfter) {
      maybePostTrickleBroadcast(machineSnapshotBefore, machineAfter, config, result).catch(
        error => console.error(`[trickle-broadcast] ${error.message}`)
      );
    }
  }

  return result;
}

/**
 * Emit automatic reactive broadcasts between daily cycles.
 *
 * Fires at most one automatic broadcast per trickle tick, keyed on transitions
 * that are worth surfacing to the office: crossing into low stock, hitting a
 * round unit-sold milestone, or dropping into a critical cash state for the
 * first time this trickle.
 *
 * The messages are intentionally terse first-person voice — they supplement the
 * manager's longer posts, not replace them.
 */
async function maybePostTrickleBroadcast(before, after, config, demand) {
  const moodBefore = computeMood(before, config);
  const moodAfter = computeMood(after, config);

  const unitsBefore = before.units_sold ?? 0;
  const unitsAfter = after.units_sold ?? 0;

  // Crossed into a worse mood state?
  const moodStateOrder = ['thriving', 'content', 'worried', 'struggling', 'critical'];
  const moodDropped =
    moodStateOrder.indexOf(moodAfter.state) > moodStateOrder.indexOf(moodBefore.state);

  // Hit a round milestone (every 25 units sold)?
  const MILESTONE = 25;
  const hitMilestone =
    unitsAfter > 0 &&
    Math.floor(unitsAfter / MILESTONE) > Math.floor(unitsBefore / MILESTONE);

  // Just sold out of a product (a slot that existed before is gone now)?
  const slotsBefore = new Set(before.slots.map(s => `${s.row}-${s.column}`));
  const slotsAfter = new Set(after.slots.map(s => `${s.row}-${s.column}`));
  const soldOut = [...slotsBefore].filter(code => !slotsAfter.has(code));

  // Cash crossed into critical for the first time this tick?
  const wentCritical = moodBefore.state !== 'critical' && moodAfter.state === 'critical';

  if (wentCritical) {
    await appendBroadcast({
      message: `Balance is down to $${money(after.finances.balance).toFixed(2)}. That is genuinely not great. I need someone to buy something today before I lose the ability to restock entirely.`,
      kind: 'plea',
      day: after.day,
    });
  } else if (soldOut.length > 0) {
    const soldOutSlot = before.slots.find(s => soldOut.includes(`${s.row}-${s.column}`));
    if (soldOutSlot) {
      await appendBroadcast({
        message: `${soldOutSlot.product} just sold out. I'm taking that as a win. More should be arriving soon — or you can talk me into restocking faster.`,
        kind: 'news',
        day: after.day,
      });
    }
  } else if (hitMilestone) {
    await appendBroadcast({
      message: `${unitsAfter} units sold. Round numbers feel good. I'm not saying you should buy more to keep that going — but I'm not not saying it.`,
      kind: 'mood',
      day: after.day,
    });
  } else if (moodDropped && demand?.units_sold === 0) {
    const MoodMessages = {
      worried: "Sales have gone quiet and I've noticed. Just saying — I'm right here.",
      struggling: "I'm struggling a bit today. If you were thinking about grabbing something, now would be a great time.",
      critical: "Things are bad. I won't dress it up.",
    };
    const msg = MoodMessages[moodAfter.state];
    if (msg) {
      await appendBroadcast({ message: msg, kind: 'plea', day: after.day });
    }
  }
}

// ── Wiring ────────────────────────────────────────────────────────────────────

/**
 * Start both timers and catch up if needed.
 *
 * Catch-up covers two cases: a brand-new machine (so a fresh deploy doesn't show
 * an empty machine until the small hours), and a process that was down when the
 * cycle hour passed.
 */
export async function startScheduler(config) {
  const machine = await read(MACHINE_FILE);
  const date = today();

  const neverRun = !machine?.last_cycle_date;
  const missedToday =
    machine?.last_cycle_date !== date && new Date().getHours() >= config.cycle.hourLocal;

  if (neverRun || missedToday) {
    const reason = neverRun ? 'first-run' : 'catch-up';
    console.log(`[cycle] running ${reason} cycle`);
    // Don't block server startup on the agent call.
    runDailyCycle(config, { reason }).catch(error =>
      console.error(`[cycle] ${reason} cycle failed: ${error.message}`)
    );
  }

  scheduleNextCycle(config);

  const trickleMs = config.cycle.trickleMinutes * 60_000;
  const trickle = setInterval(() => {
    runTrickle(config).catch(error => console.error(`[trickle] ${error.message}`));
  }, trickleMs);
  timers.push(trickle);

  console.log(
    `[cycle] daily run at ${String(config.cycle.hourLocal).padStart(2, '0')}:00 local; ` +
      `trickle every ${config.cycle.trickleMinutes}m`
  );
}

function scheduleNextCycle(config) {
  const next = nextCycleAt(config);
  const delay = Math.max(1000, next - Date.now());

  const timer = setTimeout(() => {
    runDailyCycle(config, { reason: 'scheduled' })
      .catch(error => console.error(`[cycle] scheduled cycle failed: ${error.message}`))
      .finally(() => scheduleNextCycle(config));
  }, delay);

  timers.push(timer);
}

export function stopScheduler() {
  for (const timer of timers) {
    clearTimeout(timer);
    clearInterval(timer);
  }
  timers.length = 0;
}
