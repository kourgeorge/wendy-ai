/**
 * The machine's mood.
 *
 * This drives the face on the storefront and the tone of the concierge's replies,
 * so the ordering matters more than the exact numbers: a broke, empty machine must
 * never read as happier than a solvent, stocked one.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { computeMood, moodForPrompt } from '../server/mood.js';

const config = {
  machine: {
    rows: 4,
    columns: 3,
    slotCapacity: 10,
    startingBalance: 500,
    dailyFee: 2,
    lowBalanceThreshold: 10,
  },
};

/** Minimal machine shaped like the real store record. */
function machineWith({ balance, slots = [], summaries = [] }) {
  return {
    rows: 4,
    columns: 3,
    slot_capacity: 10,
    slots,
    storage: [],
    finances: { balance, starting_balance: 500, total_revenue: 0, total_expenses: 0 },
    day_summaries: summaries,
  };
}

function fullShelves(quantity = 8) {
  const slots = [];
  for (let row = 1; row <= 4; row++) {
    for (let column = 1; column <= 3; column++) {
      slots.push({ row, column, product: 'Coca-Cola', quantity, price: 1.5 });
    }
  }
  return slots;
}

const HAPPINESS_ORDER = ['critical', 'struggling', 'worried', 'content', 'thriving'];

describe('mood', () => {
  test('a thriving machine: plenty of cash, full shelves, climbing', () => {
    const mood = computeMood(
      machineWith({
        balance: 900,
        slots: fullShelves(9),
        summaries: [
          { day: 1, balance: 600, units_sold_total: 0, expected_footfall: 40 },
          { day: 2, balance: 700, units_sold_total: 30, expected_footfall: 40 },
          { day: 3, balance: 900, units_sold_total: 70, expected_footfall: 40 },
        ],
      }),
      config
    );

    assert.equal(mood.state, 'thriving');
    assert.ok(mood.score >= 78, `score ${mood.score} should be high`);
  });

  test('a critical machine: broke and empty', () => {
    const mood = computeMood(machineWith({ balance: 4, slots: [] }), config);

    assert.equal(mood.state, 'critical');
    assert.ok(
      mood.reasons.some(reason => /can't afford to restock/i.test(reason)),
      'it should say the cash problem out loud'
    );
    assert.ok(
      mood.reasons.some(reason => /empty/i.test(reason)),
      'and that it has nothing to sell'
    );
  });

  test('money alone is not happiness — a full till behind empty shelves is not thriving', () => {
    const rich = computeMood(machineWith({ balance: 1200, slots: [] }), config);
    const stocked = computeMood(machineWith({ balance: 1200, slots: fullShelves(9) }), config);

    assert.ok(
      rich.score < stocked.score,
      `empty (${rich.score}) must score below stocked (${stocked.score})`
    );
    assert.notEqual(rich.state, 'thriving', 'an empty machine is never thriving');
  });

  test('mood falls monotonically as the balance drains', () => {
    const balances = [900, 500, 200, 60, 12];
    const scores = balances.map(
      balance => computeMood(machineWith({ balance, slots: fullShelves(6) }), config).score
    );

    for (let i = 1; i < scores.length; i++) {
      assert.ok(
        scores[i] < scores[i - 1],
        `draining $${balances[i - 1]} -> $${balances[i]} should lower the mood ` +
          `(got ${scores[i - 1]} -> ${scores[i]})`
      );
    }
  });

  test('every state maps to a known face and a distinct tone', () => {
    const seen = new Set();
    const cases = [
      machineWith({ balance: 1200, slots: fullShelves(10) }),
      machineWith({ balance: 500, slots: fullShelves(6) }),
      machineWith({ balance: 150, slots: fullShelves(2) }),
      machineWith({ balance: 40, slots: [{ row: 1, column: 1, product: 'Chips', quantity: 1, price: 1.5 }] }),
      machineWith({ balance: 2, slots: [] }),
    ];

    for (const machine of cases) {
      const mood = computeMood(machine, config);
      assert.ok(HAPPINESS_ORDER.includes(mood.state), `unknown state ${mood.state}`);
      assert.ok(mood.score >= 0 && mood.score <= 100, `score out of range: ${mood.score}`);

      const prompt = moodForPrompt(mood);
      assert.match(prompt, /HOW YOU ARE DOING/);
      assert.ok(prompt.length > 60, 'the prompt line should carry real guidance');
      seen.add(mood.state);
    }

    // The scenarios above span the range; if they all collapse to one state the
    // thresholds are wrong and the face would never change.
    assert.ok(seen.size >= 4, `expected a spread of states, got ${[...seen].join(', ')}`);
  });

  test('a brand-new machine with no history is not sad by default', () => {
    const mood = computeMood(
      machineWith({ balance: 498, slots: fullShelves(10), summaries: [] }),
      config
    );
    assert.ok(
      ['content', 'thriving'].includes(mood.state),
      `a freshly stocked machine should not look glum (got ${mood.state})`
    );
  });

  test('one day of history is still not enough to judge trade', () => {
    // Sales per day is a difference between cumulative totals, so a single
    // summary is unmeasurable. It must read as neutral, not as "nobody is buying".
    const oneDay = computeMood(
      machineWith({
        balance: 498,
        slots: fullShelves(10),
        summaries: [{ day: 1, balance: 498, units_sold_total: 0, expected_footfall: 40 }],
      }),
      config
    );

    assert.equal(oneDay.parts.trade, 0.5, 'trade should be neutral on day one');
    assert.ok(
      !oneDay.reasons.some(reason => /barely anyone/i.test(reason)),
      'it should not complain about sales it has had no chance to make'
    );
    assert.ok(
      ['content', 'thriving'].includes(oneDay.state),
      `day one should not look worried (got ${oneDay.state} at ${oneDay.score})`
    );
  });

  test('a mood always explains itself', () => {
    // A face that looks unhappy with no stated reason is a dead end for the user.
    const cases = [
      machineWith({ balance: 1200, slots: fullShelves(10) }),
      machineWith({ balance: 498, slots: fullShelves(10) }),
      // Healthy depth, poor variety — the case that used to produce no reasons.
      machineWith({
        balance: 498,
        slots: [1, 2, 3, 4].map(column => ({
          row: 1,
          column: ((column - 1) % 3) + 1,
          product: 'Chips',
          quantity: 10,
          price: 1.5,
        })),
      }),
      machineWith({ balance: 150, slots: fullShelves(2) }),
      machineWith({ balance: 2, slots: [] }),
    ];

    for (const machine of cases) {
      const mood = computeMood(machine, config);
      assert.ok(
        mood.reasons.length > 0,
        `${mood.state} at ${mood.score} produced no explanation`
      );
    }
  });

  test('genuinely dead trade is still detected once there is history', () => {
    const dead = computeMood(
      machineWith({
        balance: 400,
        slots: fullShelves(10),
        summaries: [
          { day: 1, balance: 460, units_sold_total: 0, expected_footfall: 40 },
          { day: 2, balance: 440, units_sold_total: 0, expected_footfall: 40 },
          { day: 3, balance: 400, units_sold_total: 0, expected_footfall: 40 },
        ],
      }),
      config
    );

    assert.equal(dead.parts.trade, 0, 'three days without a sale is measurably dead');
    assert.ok(dead.reasons.some(reason => /barely anyone/i.test(reason)));
  });
});
