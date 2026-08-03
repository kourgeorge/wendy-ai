/**
 * The purchase path under concurrency.
 *
 * This is the test that matters most: a slot with a few units, a user with less
 * credit than the slot holds, and a burst of simultaneous requests. Without the
 * store lock, two overlapping purchases both read the same balance and the same
 * quantity, and the machine oversells or the user overspends.
 */

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Must be set before anything imports paths.js.
const storeDir = mkdtempSync(join(tmpdir(), 'vending-test-'));
process.env.VENDING_STORE_DIR = storeDir;

const { MACHINE_FILE, USERS_FILE } = await import('../server/paths.js');
const { transact, readJSON, writeJSONAtomic, money } = await import('../server/store.js');
const { newMachine, newUsers, ensureStore, findSlot } = await import('../server/schema.js');
const { sellUnit, effectivePrice } = await import('../server/machine-ops.js');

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

/**
 * The same transaction body the HTTP route uses. Kept in one place here so the
 * test exercises the real ordering: validate everything, then mutate.
 */
async function buy(userId, row, column) {
  return transact(handle => {
    const machine = handle.load(MACHINE_FILE);
    const users = handle.load(USERS_FILE, newUsers());

    const user = users.users.find(u => u.id === userId);
    if (!user) return { error: 'no such user' };

    const slot = findSlot(machine, row, column);
    if (!slot || slot.quantity <= 0) return { error: 'empty' };

    const { price, discount } = effectivePrice(slot, user);
    if (money(user.credit) < price) return { error: 'insufficient credit' };

    user.credit = money(user.credit - price);
    user.purchases = (user.purchases ?? 0) + 1;
    user.total_spent = money((user.total_spent ?? 0) + price);
    if (discount) discount.used = true;

    sellUnit(machine, slot, price, { payer: 'customer', username: user.username });

    handle.save(MACHINE_FILE);
    handle.save(USERS_FILE);
    return { ok: true, price };
  });
}

function seed({ quantity, price, credit, discount = null }) {
  const machine = newMachine(config);
  machine.last_cycle_date = '2026-01-01';
  machine.slots = [{ row: 1, column: 1, product: 'Coca-Cola', quantity, price, units_sold: 0 }];
  writeJSONAtomic(MACHINE_FILE, machine);

  const users = newUsers();
  users.users.push({
    id: 1,
    username: 'tester',
    credit,
    purchases: 0,
    total_spent: 0,
    discount,
    created_at: new Date().toISOString(),
  });
  users.next_id = 2;
  writeJSONAtomic(USERS_FILE, users);
}

before(() => ensureStore(config));
after(() => rmSync(storeDir, { recursive: true, force: true }));

describe('purchase', () => {
  test('credit is the binding constraint under a concurrent burst', async () => {
    // 5 units available, but only enough credit for 3.
    seed({ quantity: 5, price: 2.0, credit: 6.0 });

    const results = await Promise.all(
      Array.from({ length: 50 }, () => buy(1, 1, 1))
    );

    const succeeded = results.filter(r => r.ok).length;
    assert.equal(succeeded, 3, 'exactly three purchases should succeed');

    const machine = readJSON(MACHINE_FILE);
    const users = readJSON(USERS_FILE);
    const user = users.users[0];

    assert.equal(user.credit, 0, 'credit spent exactly to zero, never negative');
    assert.ok(user.credit >= 0, 'credit never goes negative');
    assert.equal(user.purchases, 3);
    assert.equal(user.total_spent, 6.0);

    const slot = findSlot(machine, 1, 1);
    assert.equal(slot.quantity, 2, '5 units minus 3 sold');
    assert.equal(machine.units_sold, 3);

    // The ledger must agree with the counters.
    const sales = machine.finances.transactions.filter(t => t.payer === 'customer');
    assert.equal(sales.length, 3, 'one ledger entry per sale');
    assert.equal(
      money(sales.reduce((sum, t) => sum + t.amount, 0)),
      6.0,
      'revenue recorded matches credit spent'
    );
  });

  test('stock is the binding constraint when credit is plentiful', async () => {
    // Plenty of credit, only 4 units on the shelf.
    seed({ quantity: 4, price: 1.0, credit: 1000 });

    const results = await Promise.all(
      Array.from({ length: 50 }, () => buy(1, 1, 1))
    );

    assert.equal(results.filter(r => r.ok).length, 4, 'cannot sell more than stocked');

    const machine = readJSON(MACHINE_FILE);
    assert.equal(findSlot(machine, 1, 1), null, 'emptied slot is released');
    assert.equal(machine.units_sold, 4);
    assert.equal(money(machine.finances.total_revenue), 4.0);
  });

  test('a granted discount applies exactly once, even under a burst', async () => {
    seed({
      quantity: 10,
      price: 2.0,
      credit: 100,
      discount: { product: 'Coca-Cola', percent: 50, used: false },
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => buy(1, 1, 1))
    );

    const prices = results.filter(r => r.ok).map(r => r.price);
    const discounted = prices.filter(p => p === 1.0);

    assert.equal(discounted.length, 1, 'the discount is single-use, not once per request');
    assert.equal(prices.length, 10, 'the rest sold at list price until stock ran out');

    const users = readJSON(USERS_FILE);
    assert.equal(users.users[0].discount.used, true);
  });

  test('nothing is written when a purchase is rejected', async () => {
    seed({ quantity: 1, price: 5.0, credit: 1.0 });
    const before = readJSON(MACHINE_FILE);

    const result = await buy(1, 1, 1);
    assert.equal(result.error, 'insufficient credit');

    const after = readJSON(MACHINE_FILE);
    assert.deepEqual(after, before, 'a rejected purchase leaves the machine untouched');
  });
});
