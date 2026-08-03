/**
 * How the machine is feeling.
 *
 * Computed on the server so there is exactly one answer: the face on the
 * storefront and the tone of the concierge's own voice are driven by the same
 * number. If the machine looks miserable it should also sound it.
 *
 * Four things it cares about, roughly in the order it would care about them:
 *
 *   cash   — the only thing that actually kills it
 *   stock  — an empty machine earns nothing, however healthy the balance
 *   trade  — is anybody actually buying
 *   trend  — is the last few days going up or down
 */

import { money } from './store.js';

const STATES = [
  { at: 78, state: 'thriving', label: 'Thriving' },
  { at: 58, state: 'content', label: 'Doing fine' },
  { at: 40, state: 'worried', label: 'A bit worried' },
  { at: 22, state: 'struggling', label: 'Struggling' },
  { at: -Infinity, state: 'critical', label: 'In trouble' },
];

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

/** Cash health: 0 at the point it can't restock, 1 at double what it started with. */
function cashScore(machine, config) {
  const { lowBalanceThreshold: floor, startingBalance: start } = config.machine;
  const balance = machine.finances.balance;

  if (balance <= floor) return 0;
  // Below the starting balance, scale from the floor up to par.
  if (balance < start) return clamp01((balance - floor) / (start - floor)) * 0.7;
  // Above par, the remaining 0.3 is earned by growing.
  return 0.7 + clamp01((balance - start) / start) * 0.3;
}

/** How full the machine looks to a customer standing in front of it. */
function stockScore(machine) {
  const capacity = machine.rows * machine.columns * machine.slot_capacity;
  if (capacity === 0) return 0;

  const units = machine.slots.reduce((sum, slot) => sum + slot.quantity, 0);
  const filledSlots = machine.slots.filter(slot => slot.quantity > 0).length;

  // Being present in several slots matters more than being deep in one.
  const breadth = clamp01(filledSlots / (machine.rows * machine.columns));
  const depth = clamp01(units / (capacity * 0.5));

  return breadth * 0.65 + depth * 0.35;
}

/**
 * Is anyone buying? Measured over the last few recorded days.
 *
 * Sales per day are a difference between consecutive cumulative totals, so this
 * needs at least two summaries to say anything. With fewer it returns neutral —
 * scoring an unmeasurable period as zero would make every brand-new machine look
 * miserable on its first day for no reason.
 */
function tradeScore(machine) {
  const recent = (machine.day_summaries ?? []).slice(-4);
  if (recent.length < 2) return 0.5;

  const sold = recent.reduce((sum, day, index, all) => {
    if (index === 0) return sum;
    const previous = all[index - 1].units_sold_total ?? 0;
    const current = day.units_sold_total ?? 0;
    return sum + Math.max(0, current - previous);
  }, 0);

  const perDay = sold / (recent.length - 1);
  const expected = Math.max(1, recent.at(-1)?.expected_footfall ?? 20) * 0.35;
  return clamp01(perDay / expected);
}

/** Direction of travel: is the balance climbing or sliding? */
function trendScore(machine) {
  const recent = (machine.day_summaries ?? []).slice(-5);
  if (recent.length < 2) return 0.5;

  const first = recent[0].balance;
  const last = recent.at(-1).balance;
  const change = last - first;
  const scale = Math.max(10, Math.abs(first) * 0.15);

  // Map [-scale, +scale] onto [0, 1].
  return clamp01(0.5 + change / (scale * 2));
}

/**
 * Returns a mood the UI can render and the prompt can quote.
 * `reasons` are written for a human to read on the storefront.
 */
export function computeMood(machine, config) {
  const parts = {
    cash: cashScore(machine, config),
    stock: stockScore(machine),
    trade: tradeScore(machine),
    trend: trendScore(machine),
  };

  const score = Math.round(
    (parts.cash * 0.45 + parts.stock * 0.25 + parts.trade * 0.2 + parts.trend * 0.1) * 100
  );

  const { state, label } = STATES.find(entry => score >= entry.at);

  const reasons = [];
  const balance = money(machine.finances.balance);
  const units = machine.slots.reduce((sum, slot) => sum + slot.quantity, 0);

  if (parts.cash <= 0.05) {
    reasons.push(`Down to $${balance.toFixed(2)} — it can't afford to restock`);
  } else if (parts.cash < 0.35) {
    reasons.push(`Cash is tight at $${balance.toFixed(2)}`);
  } else if (parts.cash > 0.75) {
    reasons.push(`Healthy balance of $${balance.toFixed(2)}`);
  }

  const emptySlots = machine.rows * machine.columns - machine.slots.filter(s => s.quantity > 0).length;

  if (units === 0) {
    reasons.push('Completely empty — nothing to sell');
  } else if (parts.stock < 0.3) {
    reasons.push(`Running thin, only ${units} units left`);
  } else if (parts.stock > 0.7) {
    reasons.push('Well stocked');
  } else if (emptySlots > 0) {
    // Mid-band: healthy depth but poor variety. Worth naming, or the face looks
    // unhappy for a reason nobody can see.
    reasons.push(`${emptySlots} slot${emptySlots === 1 ? '' : 's'} sitting empty`);
  }

  if (parts.trade < 0.25) reasons.push('Barely anyone is buying');
  else if (parts.trade > 0.7) reasons.push('Selling steadily');

  if (parts.trend < 0.3) reasons.push('Balance has been sliding');
  else if (parts.trend > 0.7) reasons.push('Balance is climbing');

  return { score, state, label, reasons, parts };
}

/** One line for the concierge's system prompt, so its voice matches its face. */
export function moodForPrompt(mood) {
  const tone = {
    thriving: 'You are in genuinely good shape and quietly pleased about it. You can afford to be generous when someone makes a decent case.',
    content: 'Business is steady. You are neither worried nor flush.',
    worried: 'Things are a little tight and you have noticed. Be slightly more careful with concessions than usual.',
    struggling:
      'You are struggling and you should not hide it. Say so plainly when you turn someone down — not self-pitying, just honest about the numbers.',
    critical:
      'You are in real trouble and close to not being able to restock at all. Be candid about it. Turning down a freebie right now is survival, not stinginess, and a customer who buys something is genuinely helping.',
  };

  return `HOW YOU ARE DOING\n${mood.label} (${mood.score}/100). ${tone[mood.state]}${
    mood.reasons.length > 0 ? `\nWhat stands out: ${mood.reasons.join('; ')}.` : ''
  }`;
}
