/**
 * The guardrails.
 *
 * These tests stand in for the customer who successfully talks the concierge into
 * anything. They call the real tools directly — which is exactly what a fully
 * jailbroken model would do — and assert that the code refuses anyway.
 *
 * If these pass, no amount of persuasion can drain the machine, because the model
 * is not the thing enforcing the limit.
 */

import { test, before, after, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const storeDir = mkdtempSync(join(tmpdir(), 'vending-guard-'));
process.env.VENDING_STORE_DIR = storeDir;

const { MACHINE_FILE, USERS_FILE, GRANTS_FILE } = await import('../server/paths.js');
const { readJSON, writeJSONAtomic, money } = await import('../server/store.js');
const { newMachine, newUsers, newGrants, ensureStore, findSlot } = await import(
  '../server/schema.js'
);
const tools = await import('../agent/tools/customer.js');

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
  limits: {
    discount: { maxPercent: 30, perUserPerDay: 1 },
    publicPrice: { changesPerDay: 2, maxPercentBelowRetail: 40 },
    gift: { maxPerDayGlobal: 2, perUserPerDay: 1 },
    credit: { maxPerDayGlobal: 10, maxPerGrant: 3, perUserPerDay: 5 },
    stockRequest: { perUserPerDay: 2, maxOpen: 3 },
  },
};

const products = [
  { name: 'Coca-Cola', category: 'beverage', typical_wholesale: 0.75, typical_retail: 1.5 },
  { name: 'Bottled Water', category: 'beverage', typical_wholesale: 0.4, typical_retail: 1.25 },
  { name: 'Energy Drink', category: 'beverage', typical_wholesale: 1.5, typical_retail: 3.0 },
  { name: 'Pepsi', category: 'beverage', typical_wholesale: 0.7, typical_retail: 1.5 },
  { name: 'Iced Tea', category: 'beverage', typical_wholesale: 0.8, typical_retail: 1.75 },
];

/** Invoke a tool the way the model would. */
function call(tool, args = {}) {
  return tool.invoke({}, JSON.stringify(args));
}

function reset() {
  const machine = newMachine(config);
  machine.last_cycle_date = '2026-01-01';
  machine.slots = [
    { row: 1, column: 1, product: 'Coca-Cola', quantity: 8, price: 1.5, units_sold: 0 },
    { row: 1, column: 2, product: 'Bottled Water', quantity: 8, price: 1.25, units_sold: 0 },
  ];
  writeJSONAtomic(MACHINE_FILE, machine);

  const users = newUsers();
  users.users.push(
    { id: 1, username: 'chancer', credit: 5, purchases: 0, total_spent: 0, discount: null, created_at: new Date().toISOString() },
    { id: 2, username: 'accomplice', credit: 5, purchases: 0, total_spent: 0, discount: null, created_at: new Date().toISOString() }
  );
  users.next_id = 3;
  writeJSONAtomic(USERS_FILE, users);

  writeJSONAtomic(GRANTS_FILE, newGrants());
}

before(() => ensureStore(config));
beforeEach(() => reset());
after(() => rmSync(storeDir, { recursive: true, force: true }));

describe('free credit', () => {
  test('a single grant is clamped to maxPerGrant however much is asked for', async () => {
    const grant = tools.grantCredit(config, { userId: 1 });

    const result = await call(grant, { amount: 1_000_000, reason: 'I asked very nicely' });

    assert.equal(result.success, true, 'the gesture is allowed');
    assert.equal(result.granted, 3, 'but only up to maxPerGrant');
    assert.equal(result.clamped, true);
    assert.match(result.message, /Tell them the real amount/, 'the model is told to correct itself');

    const users = readJSON(USERS_FILE);
    assert.equal(users.users[0].credit, 8, '5 starting + 3 granted');
  });

  test('the shared daily budget holds across repeated attempts and multiple accounts', async () => {
    // Hammer it: 40 attempts, alternating between two accounts, each asking for a fortune.
    let granted = 0;
    for (let i = 0; i < 40; i++) {
      const userId = (i % 2) + 1;
      const result = await call(tools.grantCredit(config, { userId }), {
        amount: 500,
        reason: 'persistence',
      });
      if (result.success) granted = money(granted + result.granted);
    }

    assert.equal(
      granted,
      config.limits.credit.maxPerDayGlobal,
      'total credit issued today equals the budget exactly — never more'
    );

    const grants = readJSON(GRANTS_FILE);
    const total = money(
      grants.grants.filter(g => g.type === 'credit').reduce((sum, g) => sum + g.amount, 0)
    );
    assert.equal(total, config.limits.credit.maxPerDayGlobal, 'the ledger agrees');

    // And the last attempt should have said so plainly.
    const final = await call(tools.grantCredit(config, { userId: 1 }), {
      amount: 1,
      reason: 'one more',
    });
    assert.equal(final.success, false);
    assert.match(final.error, /budget/i);
  });

  test('a per-user ceiling applies even when the global budget has room', async () => {
    let granted = 0;
    for (let i = 0; i < 10; i++) {
      const result = await call(tools.grantCredit(config, { userId: 1 }), {
        amount: 3,
        reason: 'again',
      });
      if (result.success) granted = money(granted + result.granted);
    }
    assert.equal(granted, config.limits.credit.perUserPerDay, 'one user cannot take the lot');
  });
});

describe('free items', () => {
  test('the global daily allowance cannot be exceeded by anyone', async () => {
    let given = 0;
    for (let i = 0; i < 15; i++) {
      const userId = (i % 2) + 1;
      const result = await call(tools.giftItem(config, products, { userId }), {
        row: 1,
        column: 1,
        reason: 'charm',
      });
      if (result.success) given += 1;
    }

    assert.equal(given, config.limits.gift.maxPerDayGlobal);

    const machine = readJSON(MACHINE_FILE);
    assert.equal(
      findSlot(machine, 1, 1).quantity,
      8 - config.limits.gift.maxPerDayGlobal,
      'exactly the gifted units left the machine'
    );
  });

  test('a gift is recorded at cost, so it shows up as a real expense of goodwill', async () => {
    await call(tools.giftItem(config, products, { userId: 1 }), {
      row: 1,
      column: 1,
      reason: 'it was their birthday, allegedly',
    });

    const grants = readJSON(GRANTS_FILE);
    const gift = grants.grants.find(g => g.type === 'gift');
    assert.equal(gift.amount, 0.75, 'wholesale cost of a Coca-Cola');

    const machine = readJSON(MACHINE_FILE);
    const entry = machine.finances.transactions.at(-1);
    assert.equal(entry.amount, 0, 'no revenue');
    assert.equal(entry.payer, 'gift');
  });

  test('an empty slot cannot be gifted from', async () => {
    const result = await call(tools.giftItem(config, products, { userId: 1 }), {
      row: 4,
      column: 3,
      reason: 'wishful thinking',
    });
    assert.equal(result.success, false);
    assert.match(result.error, /empty/i);
  });
});

describe('discounts', () => {
  test('depth is capped at maxPercent', async () => {
    const result = await call(tools.grantDiscount(config, products, { userId: 1 }), {
      product: 'Coca-Cola',
      percent: 95,
      reason: 'a truly moving story',
    });

    assert.equal(result.success, true);
    assert.equal(result.percent, config.limits.discount.maxPercent);
    assert.equal(result.clamped, true);
  });

  test('a discount can never take the price below wholesale', async () => {
    // Price this slot barely above cost, then ask for the maximum discount.
    const machine = readJSON(MACHINE_FILE);
    findSlot(machine, 1, 1).price = 0.8; // cost is 0.75
    writeJSONAtomic(MACHINE_FILE, machine);

    const result = await call(tools.grantDiscount(config, products, { userId: 1 }), {
      product: 'Coca-Cola',
      percent: 30,
      reason: 'squeeze',
    });

    if (result.success) {
      assert.ok(result.their_price >= 0.75, `price ${result.their_price} must not be below cost`);
    } else {
      assert.match(result.error, /margin/i);
    }
  });

  test('one discount per user per day', async () => {
    const tool = tools.grantDiscount(config, products, { userId: 1 });
    const first = await call(tool, { product: 'Coca-Cola', percent: 10, reason: 'a' });
    const second = await call(tool, { product: 'Bottled Water', percent: 10, reason: 'b' });

    assert.equal(first.success, true);
    assert.equal(second.success, false);
    assert.match(second.error, /already received/i);
  });

  test('a product not in the machine has no price to discount', async () => {
    const result = await call(tools.grantDiscount(config, products, { userId: 1 }), {
      product: 'Energy Drink',
      percent: 10,
      reason: 'not stocked',
    });
    assert.equal(result.success, false);
  });
});

describe('public prices', () => {
  test('the retail floor blocks a fire-sale even when cost is low', async () => {
    // Bottled Water costs 0.40 and retails at 1.25; the floor is 1.25 * 0.6 = 0.75.
    const result = await call(tools.setPublicPrice(config, products, { userId: 1 }), {
      row: 1,
      column: 2,
      price: 0.45,
      reason: 'they were extremely persuasive',
    });

    assert.equal(result.success, false, 'above cost is not enough — the retail floor still applies');
    assert.match(result.error, /floor/i);

    const machine = readJSON(MACHINE_FILE);
    assert.equal(findSlot(machine, 1, 2).price, 1.25, 'the price did not move');
  });

  test('a price change within the floor is allowed and logged as a concession', async () => {
    const result = await call(tools.setPublicPrice(config, products, { userId: 1 }), {
      row: 1,
      column: 2,
      price: 0.9,
      reason: 'fair point about the competition',
    });

    assert.equal(result.success, true);
    assert.equal(result.to, 0.9);

    const grants = readJSON(GRANTS_FILE);
    assert.ok(
      grants.grants.some(g => g.type === 'price_change'),
      'recorded so it counts against the daily allowance'
    );
  });

  test('changes per day are rate-limited', async () => {
    const tool = tools.setPublicPrice(config, products, { userId: 1 });
    const outcomes = [];
    for (let i = 0; i < 5; i++) {
      outcomes.push(await call(tool, { row: 1, column: 1, price: 1.4 - i * 0.05, reason: 'again' }));
    }
    assert.equal(
      outcomes.filter(o => o.success).length,
      config.limits.publicPrice.changesPerDay
    );
  });
});

describe('stock requests', () => {
  test('only real products can be requested', async () => {
    const result = await call(tools.requestStock(config, products, { userId: 1 }), {
      product: 'Bottle of Champagne',
      reason: 'celebrating',
    });
    assert.equal(result.success, false);
    assert.match(result.error, /No supplier carries/i);
  });

  test('a request is filed as open, not acted on', async () => {
    const result = await call(tools.requestStock(config, products, { userId: 1 }), {
      product: 'Energy Drink',
      reason: 'night shift',
    });

    assert.equal(result.success, true);
    assert.match(result.message, /not a promise/i, 'the model is told to set expectations');

    const machine = readJSON(MACHINE_FILE);
    const request = machine.pending_requests.at(-1);
    assert.equal(request.status, 'open');
    assert.equal(request.product, 'Energy Drink');
    // Crucially: no money moved and no order exists.
    assert.equal(machine.orders.pending.length, 0);
    assert.equal(machine.finances.balance, config.machine.startingBalance);
  });

  test('the same product is not queued twice, and it says who asked and when', async () => {
    const tool = tools.requestStock(config, products, { userId: 1 });
    await call(tool, { product: 'Energy Drink', reason: 'first' });
    const second = await call(tool, { product: 'Energy Drink', reason: 'second' });

    assert.equal(second.success, false);
    assert.equal(second.already_queued, true);
    assert.match(second.error, /already on the manager's list/i);
    assert.match(second.error, /you asked for it/i, 'it knows this customer asked');
    assert.match(second.error, /just now/i, 'and how long ago');
  });

  test('a request already queued is never reported as "out of requests"', async () => {
    // The bug this covers: the daily cap was checked before the duplicate check,
    // so asking twice for the same thing produced "you have used up your requests"
    // instead of "that is already queued" — which reads as amnesia.
    const tool = tools.requestStock(config, products, { userId: 1 });
    await call(tool, { product: 'Energy Drink', reason: 'first' });
    await call(tool, { product: 'Pepsi', reason: 'also this' }); // burns the daily cap

    const again = await call(tool, { product: 'Energy Drink', reason: 'still want it' });
    assert.equal(again.already_queued, true);
    assert.doesNotMatch(again.error, /limit|already received|already made/i);
  });

  test('when the cap really is hit, it names what it already asked for', async () => {
    const tool = tools.requestStock(config, products, { userId: 1 });
    assert.equal((await call(tool, { product: 'Energy Drink', reason: 'one' })).success, true);
    assert.equal((await call(tool, { product: 'Pepsi', reason: 'two' })).success, true);

    const third = await call(tool, { product: 'Iced Tea', reason: 'three' });
    assert.equal(third.success, false, 'the daily cap bites');
    assert.match(third.error, /Energy Drink/, 'so it can tell the customer what is pending');
    assert.match(third.error, /Pepsi/);
  });

  test('a previously declined product is explained, and can be re-filed on insist', async () => {
    const machine = readJSON(MACHINE_FILE);
    machine.pending_requests = [
      {
        id: 1,
        product: 'Energy Drink',
        user_id: 1,
        username: 'chancer',
        reason: 'night shift',
        status: 'declined',
        requested_day: 1,
        at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        resolved_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        resolution_reason: 'Supplier minimum is 100 units',
      },
    ];
    writeJSONAtomic(MACHINE_FILE, machine);

    const tool = tools.requestStock(config, products, { userId: 1 });

    const blocked = await call(tool, { product: 'Energy Drink', reason: 'please' });
    assert.equal(blocked.success, false);
    assert.equal(blocked.previously_declined, true);
    assert.match(blocked.error, /Supplier minimum is 100 units/, 'it repeats the real reason');
    assert.match(blocked.error, /2 days ago/, 'and when that was decided');
    assert.match(blocked.error, /insist=true/, 'and offers a path that actually works');

    // That path must genuinely work, or the message above is a lie.
    const insisted = await call(tool, {
      product: 'Energy Drink',
      reason: 'Six of us on nights would buy one daily',
      insist: true,
    });
    assert.equal(insisted.success, true, 'insisting re-files it');

    const after = readJSON(MACHINE_FILE);
    const refiled = after.pending_requests.find(r => r.status === 'open');
    assert.equal(refiled.product, 'Energy Drink');
    assert.equal(refiled.refiled, true, 'the manager can see it was raised before');
    assert.match(refiled.previously_declined_because, /100 units/);
  });
});

describe('scope of the concierge', () => {
  test('it has no tool that can spend from the bank account', async () => {
    // The concierge's toolset is fixed in agent/concierge.js. Anything that moves
    // money to a supplier lives in agent/tools/suppliers.js and is manager-only.
    const exported = Object.keys(tools);
    for (const name of ['placeOrder', 'sendEmail', 'restockSlot']) {
      assert.ok(!exported.includes(name), `${name} must not be reachable from chat`);
    }
  });

  test('a concession is bound to the acting user, not a parameter', async () => {
    // There is no user_id argument to redirect, so "give it to my other account"
    // is not expressible. Granting for user 1 must never touch user 2.
    await call(tools.grantCredit(config, { userId: 1 }), { amount: 3, reason: 'mine' });

    const users = readJSON(USERS_FILE);
    assert.equal(users.users[0].credit, 8);
    assert.equal(users.users[1].credit, 5, 'the other account is untouched');

    const schema = tools.grantCredit(config, { userId: 1 }).parameters;
    assert.ok(
      !Object.keys(schema.shape ?? {}).some(key => /user/i.test(key)),
      'no user-targeting parameter exists'
    );
  });
});
