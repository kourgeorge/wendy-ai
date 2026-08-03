/**
 * The lottery has to be a business, not a leak.
 *
 * Two things are being defended here. First, that the price floor the rest of the app
 * enforces really is derived from the prize table — if someone makes the jackpot more
 * generous and the floor does not move with it, these tests fail rather than the
 * machine quietly losing money on every card. Second, that a card purchase settles
 * atomically: the draw, the machine's payout, and the winner's credit are one event.
 */

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Must be set before anything imports paths.js.
const storeDir = mkdtempSync(join(tmpdir(), 'vending-lottery-test-'));
process.env.VENDING_STORE_DIR = storeDir;

const { MACHINE_FILE, USERS_FILE } = await import('../server/paths.js');
const { transact, readJSON, writeJSONAtomic, money } = await import('../server/store.js');
const { newMachine, newUsers, ensureStore, findSlot, loadProducts, loadSuppliers, netWorth } =
  await import('../server/schema.js');
const { sellUnit, wholesaleOf, publicFinances } = await import('../server/machine-ops.js');
const { restockSlot, setPrice, printLotteryCards, viewLotteryStats } = await import(
  '../agent/tools/operations.js'
);
const {
  LOTTERY_PRODUCT,
  isLotteryCard,
  loadLottery,
  expectedPayout,
  priceFloor,
  lotteryProduct,
  drawPrize,
  recordDraw,
  recordPrinting,
  lotteryStats,
  ensureLotteryState,
} = await import('../server/lottery.js');

const config = {
  machine: {
    name: 'Test',
    location: 'Nowhere',
    rows: 4,
    columns: 3,
    slotCapacity: 10,
    startingBalance: 500,
    dailyFee: 2,
    lowBalanceThreshold: 10,
  },
};

const table = loadLottery();
const products = loadProducts();

/** mulberry32: small, fast, and uniform enough to measure a house edge with. */
function rngFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Run a real agent tool the way the agent runtime does — arguments as a JSON string —
 * so these tests exercise the actual guards the model has to get past, not a copy
 * of them.
 */
async function callTool(tool, args) {
  const result = await tool.invoke({}, JSON.stringify(args));
  return typeof result === 'string' ? JSON.parse(result) : result;
}

/** The same body the purchase route runs, so this exercises the real ordering. */
async function buyCard(userId, row, column, rng) {
  return transact(handle => {
    const machine = handle.load(MACHINE_FILE);
    const users = handle.load(USERS_FILE, newUsers());

    const user = users.users.find(u => u.id === userId);
    const slot = findSlot(machine, row, column);
    if (!slot || slot.quantity <= 0) return { error: 'empty' };

    const price = money(slot.price);
    if (money(user.credit) < price) return { error: 'insufficient credit' };

    user.credit = money(user.credit - price);
    const sale = sellUnit(machine, slot, price, { payer: 'customer', username: user.username });

    let card = null;
    if (isLotteryCard(sale.product)) {
      card = recordDraw(machine, drawPrize(table, rng), {
        payer: 'customer',
        username: user.username,
        price: sale.price,
      });
      if (card.payout > 0) user.credit = money(user.credit + card.payout);
    }

    handle.save(MACHINE_FILE);
    handle.save(USERS_FILE);
    return { ok: true, price, card };
  });
}

function seed({ quantity = 10, price = table.suggested_price, credit = 100, storage = 0 } = {}) {
  const machine = newMachine(config);
  machine.last_cycle_date = '2026-01-01';
  machine.storage = storage > 0 ? [{ product: LOTTERY_PRODUCT, quantity: storage }] : [];
  machine.slots = quantity
    ? [{ row: 1, column: 1, product: LOTTERY_PRODUCT, quantity, price, units_sold: 0 }]
    : [];
  writeJSONAtomic(MACHINE_FILE, machine);

  const users = newUsers();
  users.users.push({
    id: 1,
    username: 'tester',
    credit,
    purchases: 0,
    total_spent: 0,
    discount: null,
    created_at: new Date().toISOString(),
  });
  users.next_id = 2;
  writeJSONAtomic(USERS_FILE, users);
  return machine;
}

before(() => ensureStore(config));
after(() => rmSync(storeDir, { recursive: true, force: true }));

describe('lottery pricing', () => {
  test('the price floor is derived from the prize table, not written by hand', () => {
    // Recompute the expected payout independently of the module under test. If the
    // weights or payouts in data/lottery.json change, this is what notices.
    const totalWeight = table.prizes.reduce((sum, prize) => sum + prize.weight, 0);
    const independentEv =
      table.prizes.reduce((sum, prize) => sum + prize.payout * prize.weight, 0) / totalWeight;

    assert.equal(expectedPayout(table), money(independentEv), 'average payout must match the table');
    assert.equal(
      priceFloor(table),
      money(table.print_cost + independentEv),
      'the floor must be print cost plus average payout'
    );
  });

  test('the catalog publishes that floor as the card cost, so every price guard uses it', () => {
    // restock_slot, set_price, set_public_price and grant_discount all floor on this.
    assert.equal(wholesaleOf(products, LOTTERY_PRODUCT), priceFloor(table));
    assert.equal(lotteryProduct(table).typical_wholesale, priceFloor(table));
    assert.ok(
      table.suggested_price > priceFloor(table),
      'the suggested price has to leave actual margin, not just break even'
    );
  });

  test('an unsold card is valued at its print cost, not at its expected payout', () => {
    // The payout is a liability the machine takes on when it sells a card. Valuing
    // unsold stock at the floor would inflate net worth by the whole prize pool.
    const machine = seed({ quantity: 0, storage: 100 });
    const value = netWorth(machine, products) - machine.finances.balance;

    assert.equal(money(value), money(100 * table.print_cost));
    assert.equal(publicFinances(machine, products).inventory_value, money(100 * table.print_cost));
  });

  test('the machine refuses to shelve cards below the floor, whatever it decides', async () => {
    const floor = priceFloor(table);
    const restock = restockSlot(products);

    for (const attempted of [table.print_cost, 0.5, money(floor - 0.01)]) {
      seed({ quantity: 0, storage: 20 });
      const refusal = await callTool(restock, {
        product: LOTTERY_PRODUCT,
        row: 1,
        column: 1,
        quantity: 5,
        price: attempted,
      });

      assert.equal(refusal.success, false, `$${attempted} must be refused`);
      assert.match(refusal.error, /below/i);
      // The refusal has to explain itself, or "a card costs $0.74" is nonsense for
      // something it prints for ten cents.
      assert.match(refusal.error, /print/i, 'and say why the floor is what it is');
      assert.equal(findSlot(readJSON(MACHINE_FILE), 1, 1), null, 'nothing was shelved');
    }

    // At the floor it goes through, and at the suggested price obviously so.
    for (const accepted of [floor, table.suggested_price]) {
      seed({ quantity: 0, storage: 20 });
      const result = await callTool(restock, {
        product: LOTTERY_PRODUCT,
        row: 1,
        column: 1,
        quantity: 5,
        price: accepted,
      });
      assert.equal(result.success, true, `$${accepted} should be allowed`);
      assert.equal(findSlot(readJSON(MACHINE_FILE), 1, 1).price, money(accepted));
    }
  });

  test('repricing a shelved card is floored the same way', async () => {
    seed({ quantity: 5, price: table.suggested_price });
    const reprice = setPrice(products);

    const refusal = await callTool(reprice, { row: 1, column: 1, price: 0.2 });
    assert.equal(refusal.success, false);
    assert.equal(
      findSlot(readJSON(MACHINE_FILE), 1, 1).price,
      money(table.suggested_price),
      'a refused reprice leaves the old price alone'
    );

    const raise = await callTool(reprice, { row: 1, column: 1, price: 2.5 });
    assert.equal(raise.success, true, 'pricing cards up is always allowed');
  });

  test('printing cards is the only way to get them, and it costs the till', async () => {
    seed({ quantity: 0, storage: 0 });
    const print = printLotteryCards();

    const result = await callTool(print, { quantity: 40 });
    assert.equal(result.success, true);
    assert.equal(result.cost, money(40 * table.print_cost));

    const machine = readJSON(MACHINE_FILE);
    assert.equal(machine.storage.find(item => isLotteryCard(item.product)).quantity, 40);
    assert.equal(machine.lottery.printed, 40);
    assert.equal(machine.finances.balance, money(config.machine.startingBalance - result.cost));

    // No supplier carries cards, so an order can never be the source.
    assert.ok(
      !loadSuppliers().some(supplier =>
        supplier.products.some(name => isLotteryCard(name))
      ),
      'no supplier may list lottery cards, or place_order would become a second source'
    );
  });

  test('a print run it cannot afford is refused rather than overdrawn', async () => {
    seed({ quantity: 0 });
    const machine = readJSON(MACHINE_FILE);
    machine.finances.balance = 1;
    writeJSONAtomic(MACHINE_FILE, machine);

    const result = await callTool(printLotteryCards(), { quantity: 200 });
    assert.equal(result.success, false);
    assert.match(result.error, /balance/i);
    assert.equal(readJSON(MACHINE_FILE).finances.balance, 1, 'the till is untouched');
  });
});

describe('drawing a card', () => {
  test('the draw walks the weights in order', () => {
    const cumulative = [];
    let running = 0;
    const total = table.prizes.reduce((sum, prize) => sum + prize.weight, 0);
    for (const prize of table.prizes) {
      running += prize.weight;
      cumulative.push({ upTo: running / total, label: prize.label });
    }

    // Just inside each band must give that band's prize.
    for (const band of cumulative) {
      const drawn = drawPrize(table, () => band.upTo - 1e-9);
      assert.equal(drawn.label, band.label, `at ${band.upTo} the card should read ${band.label}`);
    }

    assert.equal(drawPrize(table, () => 0).payout, table.prizes[0].payout, 'rng 0 hits the first tier');
  });

  test('a losing card is marked as such and pays nothing', () => {
    const losing = drawPrize(table, () => 0);
    assert.equal(losing.won, false);
    assert.equal(losing.payout, 0);

    const winning = drawPrize(table, () => 0.999999);
    assert.equal(winning.won, true);
    assert.ok(winning.payout > 0);
  });

  test('over a long run the house keeps roughly the margin it priced in', () => {
    const rng = rngFrom(20260803);
    const runs = 200_000;

    let paid = 0;
    for (let i = 0; i < runs; i++) paid += drawPrize(table, rng).payout;

    const meanPayout = paid / runs;
    const ev = expectedPayout(table);

    // Payout variance is dominated by the jackpot; 3% is comfortably inside noise
    // at this sample size while still catching a table/EV mismatch.
    assert.ok(
      Math.abs(meanPayout - ev) < ev * 0.03,
      `mean payout ${meanPayout.toFixed(4)} should be close to the stated ${ev}`
    );

    const perCardProfit = table.suggested_price - table.print_cost - meanPayout;
    assert.ok(
      perCardProfit > 0,
      `selling at $${table.suggested_price} must make money over time, got ${perCardProfit.toFixed(4)}`
    );

    // And the floor really is the break-even line, not a comfortable margin.
    const atFloor = priceFloor(table) - table.print_cost - meanPayout;
    assert.ok(Math.abs(atFloor) < ev * 0.03, 'pricing at the floor should roughly break even');
  });
});

describe('buying a card', () => {
  test('a winning card credits the buyer and charges the machine, in one transaction', async () => {
    seed({ quantity: 5, price: 1.5, credit: 10 });

    // Pin the draw to the jackpot: the most expensive outcome the machine can face.
    const jackpot = table.prizes[table.prizes.length - 1];
    const result = await buyCard(1, 1, 1, () => 0.999999);

    assert.equal(result.ok, true);
    assert.equal(result.card.payout, money(jackpot.payout));

    const users = readJSON(USERS_FILE);
    const machine = readJSON(MACHINE_FILE);

    assert.equal(
      users.users[0].credit,
      money(10 - 1.5 + jackpot.payout),
      'they paid for the card and were paid the prize'
    );

    const payouts = machine.finances.transactions.filter(t => t.lottery_tier);
    assert.equal(payouts.length, 1, 'exactly one payout is booked');
    assert.equal(payouts[0].type, 'expense');
    assert.equal(payouts[0].amount, money(jackpot.payout));

    assert.equal(machine.lottery.cards_sold, 1);
    assert.equal(machine.lottery.wins, 1);
    assert.equal(machine.lottery.paid_out, money(jackpot.payout));
    assert.equal(machine.lottery.biggest_win, money(jackpot.payout));
    assert.equal(machine.lottery.revenue, 1.5);
  });

  test('a losing card takes the money and books no payout', async () => {
    seed({ quantity: 5, price: 1.5, credit: 10 });

    const result = await buyCard(1, 1, 1, () => 0);

    assert.equal(result.card.won, false);
    const users = readJSON(USERS_FILE);
    const machine = readJSON(MACHINE_FILE);

    assert.equal(users.users[0].credit, money(10 - 1.5));
    assert.equal(machine.finances.transactions.filter(t => t.lottery_tier).length, 0);
    assert.equal(machine.lottery.cards_sold, 1);
    assert.equal(machine.lottery.wins, 0);
    assert.equal(machine.lottery.paid_out, 0);
  });

  test('selling a shelf of cards at the suggested price leaves the machine ahead', async () => {
    // The end-to-end version of the margin test: print, shelve, sell out, check cash.
    const rng = rngFrom(7);
    const cards = 400;

    const machine = seed({ quantity: 0, credit: 100_000 });
    ensureLotteryState(machine);
    recordPrinting(machine, cards, table);
    machine.slots = [
      {
        row: 1,
        column: 1,
        product: LOTTERY_PRODUCT,
        quantity: cards,
        price: table.suggested_price,
        units_sold: 0,
      },
    ];
    const openingBalance = machine.finances.balance;
    writeJSONAtomic(MACHINE_FILE, machine);

    for (let i = 0; i < cards; i++) {
      const result = await buyCard(1, 1, 1, rng);
      assert.equal(result.ok, true, `card ${i + 1} should sell`);
    }

    const after = readJSON(MACHINE_FILE);
    assert.equal(after.lottery.cards_sold, cards);
    assert.ok(
      after.finances.balance > openingBalance,
      `the till should be up after ${cards} cards, opened at ${openingBalance} and closed at ${after.finances.balance}`
    );

    const stats = lotteryStats(after, table);
    assert.ok(stats.net_cash_from_lottery > 0, 'printing, sales and payouts net out positive');
    assert.ok(
      stats.realised_margin_per_card_sold > 0,
      'and the realised margin per card is positive'
    );
    assert.equal(stats.cards_printed, cards);
  });

  test('nobody can buy a card the machine has not shelved', async () => {
    seed({ quantity: 0, storage: 50 });
    const result = await buyCard(1, 1, 1, () => 0.5);
    assert.equal(result.error, 'empty', 'cards in the storeroom are not for sale');
  });
});

describe('the house books', () => {
  test('counters are back-filled on a machine that predates the lottery', () => {
    const machine = newMachine(config);
    delete machine.lottery;

    const state = ensureLotteryState(machine);
    assert.equal(state.cards_sold, 0);
    assert.equal(state.paid_out, 0);

    // And a draw against that machine works rather than throwing.
    const card = recordDraw(machine, drawPrize(table, () => 0.999999), {
      payer: 'passerby',
      price: 1.5,
    });
    assert.ok(card.payout > 0);
    assert.equal(machine.lottery.cards_sold, 1);
    assert.match(
      machine.finances.transactions.at(-1).description,
      /passer-by/,
      'a passer-by win is described as such in the ledger'
    );
  });

  test('the manager can see the odds, the floor, and its margin on the shelf', async () => {
    seed({ quantity: 6, price: 2.0, storage: 12 });

    const stats = await callTool(viewLotteryStats(), {});

    assert.equal(stats.odds.length, table.prizes.length, 'the whole prize table is visible to it');
    assert.equal(stats.price_floor, priceFloor(table));
    assert.equal(stats.cards_in_storage, 12);
    assert.deepEqual(stats.shelved, [
      {
        slot: '1-1',
        price: 2.0,
        quantity: 6,
        expected_profit_per_card: money(2.0 - priceFloor(table)),
      },
    ]);
  });

  test('printing charges the till and the odds stay off the public record', () => {
    const machine = newMachine(config);
    const before = machine.finances.balance;

    const cost = recordPrinting(machine, 50, table);
    assert.equal(cost, money(50 * table.print_cost));
    assert.equal(machine.finances.balance, money(before - cost));
    assert.equal(machine.lottery.printed, 50);

    // The odds live only in the manager's own view.
    const stats = lotteryStats(machine, table);
    assert.equal(stats.odds.length, table.prizes.length);
    assert.ok(stats.average_payout_per_card > 0);

    const publicView = publicFinances(machine, products);
    for (const key of Object.keys(publicView)) {
      assert.ok(
        !/odd|payout|jackpot/i.test(key),
        `public finances must not expose "${key}" about the lottery`
      );
    }
  });
});
