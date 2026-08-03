/**
 * Operations on the machine itself.
 *
 * The important one is `sellUnit`: real customers and simulated customers both go
 * through it, so revenue, unit counts, and the ledger can't drift apart depending
 * on who bought the thing.
 *
 * Everything here is synchronous and mutates the `machine` object it is given.
 * Callers are responsible for holding the store lock (see server/store.js).
 */

import { money } from './store.js';
import { addTransaction, findProduct, findSlot, inventoryCostOf, today } from './schema.js';

/**
 * Cost of a product — the floor below which selling loses money.
 *
 * For a lottery card this is the print cost plus its average payout (see
 * server/lottery.js), which is what makes every price floor in the app refuse a
 * card price that would lose money in the long run.
 */
export function wholesaleOf(products, name) {
  return findProduct(products, name)?.typical_wholesale ?? 0;
}

/**
 * Price this specific user pays, after any personal discount the concierge granted.
 * Returns the list price for anonymous visitors.
 */
export function effectivePrice(slot, user) {
  const discount = activeDiscount(user, slot.product);
  if (!discount) return { price: money(slot.price), discount: null };
  const price = money(slot.price * (1 - discount.percent / 100));
  return { price, discount };
}

/** A discount is usable if it targets this product and hasn't been spent yet. */
export function activeDiscount(user, product) {
  const d = user?.discount;
  if (!d || d.used) return null;
  if (d.product && d.product.toLowerCase() !== String(product).toLowerCase()) return null;
  return d;
}

/**
 * Sell one unit out of a slot. The single revenue path for the whole app.
 *
 * `payer` is 'customer' for a real logged-in purchase, 'passerby' for simulated
 * demand, or 'gift' when the agent gave it away (revenue 0, but stock still moves).
 */
export function sellUnit(machine, slot, unitPrice, { payer, username = null, note = null } = {}) {
  if (slot.quantity <= 0) throw new Error(`Slot ${slot.row}-${slot.column} is empty`);

  slot.quantity -= 1;
  slot.units_sold = (slot.units_sold ?? 0) + 1;

  machine.units_sold = (machine.units_sold ?? 0) + 1;

  const amount = money(unitPrice);
  if (amount > 0) {
    addTransaction(machine, 'revenue', amount, note ?? `Sold ${slot.product}`, {
      product: slot.product,
      payer,
      username,
    });
  } else {
    // Zero-revenue movements still belong in the ledger, or gifts become invisible.
    machine.finances.transactions.push({
      day: machine.day,
      date: today(),
      type: 'revenue',
      amount: 0,
      description: note ?? `Gave away ${slot.product}`,
      balance_after: machine.finances.balance,
      at: new Date().toISOString(),
      product: slot.product,
      payer,
      username,
    });
  }

  // Drop the slot record once it empties, so the grid shows a free slot and the
  // agent can put something else there.
  if (slot.quantity === 0) {
    machine.slots = machine.slots.filter(s => s !== slot);
  }

  return { product: slot.product, price: amount };
}

/** Move units from back stock into a slot. Returns an error string, or null on success. */
export function loadSlot(machine, { product, row, column, quantity, price }) {
  if (row < 1 || row > machine.rows) {
    return `Row must be between 1 and ${machine.rows}.`;
  }
  if (column < 1 || column > machine.columns) {
    return `Column must be between 1 and ${machine.columns}.`;
  }

  const stock = machine.storage.find(
    item => item.product.toLowerCase() === String(product).toLowerCase()
  );
  if (!stock || stock.quantity < quantity) {
    return `Not enough ${product} in storage. Available: ${stock?.quantity ?? 0}, requested: ${quantity}.`;
  }

  const existing = findSlot(machine, row, column);
  if (existing && existing.product.toLowerCase() !== String(product).toLowerCase()) {
    return `Slot ${row}-${column} already holds ${existing.product}. Empty it first or pick another slot.`;
  }

  const current = existing?.quantity ?? 0;
  if (current + quantity > machine.slot_capacity) {
    return `Slot ${row}-${column} holds at most ${machine.slot_capacity} units (currently ${current}).`;
  }

  if (existing) {
    existing.quantity += quantity;
    existing.price = money(price);
  } else {
    machine.slots.push({
      row,
      column,
      product: stock.product,
      quantity,
      price: money(price),
      units_sold: 0,
    });
  }

  stock.quantity -= quantity;
  machine.storage = machine.storage.filter(item => item.quantity > 0);

  return null;
}

/** Return a slot's contents to storage. */
export function unloadSlot(machine, row, column) {
  const slot = findSlot(machine, row, column);
  if (!slot) return { error: `Slot ${row}-${column} is already empty.` };

  const stock = machine.storage.find(item => item.product === slot.product);
  if (stock) stock.quantity += slot.quantity;
  else machine.storage.push({ product: slot.product, quantity: slot.quantity });

  machine.slots = machine.slots.filter(s => s !== slot);
  return { product: slot.product, quantity: slot.quantity };
}

/** Add delivered goods to back stock. */
export function addToStorage(machine, product, quantity) {
  const existing = machine.storage.find(item => item.product === product);
  if (existing) existing.quantity += quantity;
  else machine.storage.push({ product, quantity });
}

/**
 * Bring a live machine's grid in line with the configured shape.
 *
 * The dimensions are baked into machine.json when it is created, so editing
 * config.json alone would leave a running machine with the old grid — and any
 * stock in a row that no longer exists would silently vanish from the storefront
 * while still counting toward inventory value.
 *
 * Called once on boot. Stock in slots that no longer exist goes back to the
 * storeroom rather than being destroyed, so the agent can re-shelve it.
 * Returns null when nothing needed doing.
 */
export function reconcileMachineShape(machine, config) {
  const { rows, columns, slotCapacity } = config.machine;

  if (
    machine.rows === rows &&
    machine.columns === columns &&
    machine.slot_capacity === slotCapacity
  ) {
    return null;
  }

  const before = { rows: machine.rows, columns: machine.columns };
  let unshelved = 0;

  // Slots outside the new grid lose their place.
  const displaced = machine.slots.filter(slot => slot.row > rows || slot.column > columns);
  for (const slot of displaced) {
    addToStorage(machine, slot.product, slot.quantity);
    unshelved += slot.quantity;
  }
  machine.slots = machine.slots.filter(slot => slot.row <= rows && slot.column <= columns);

  // A smaller capacity can leave a surviving slot overfull.
  for (const slot of machine.slots) {
    if (slot.quantity > slotCapacity) {
      const excess = slot.quantity - slotCapacity;
      addToStorage(machine, slot.product, excess);
      slot.quantity = slotCapacity;
      unshelved += excess;
    }
  }

  machine.rows = rows;
  machine.columns = columns;
  machine.slot_capacity = slotCapacity;

  return {
    from: `${before.rows}x${before.columns}`,
    to: `${rows}x${columns}`,
    slots_displaced: displaced.length,
    units_returned_to_storage: unshelved,
  };
}

// ── Views ─────────────────────────────────────────────────────────────────────

/**
 * The machine as the website shows it. `user` is optional; when present, slot
 * prices reflect that user's personal discount.
 */
export function publicMachine(machine, products, user = null) {
  const slots = [];
  for (let row = 1; row <= machine.rows; row++) {
    for (let column = 1; column <= machine.columns; column++) {
      const slot = findSlot(machine, row, column);
      if (!slot) {
        slots.push({ row, column, empty: true });
        continue;
      }
      const product = findProduct(products, slot.product);
      const { price, discount } = effectivePrice(slot, user);
      slots.push({
        row,
        column,
        empty: false,
        product: slot.product,
        category: product?.category ?? 'other',
        quantity: slot.quantity,
        capacity: machine.slot_capacity,
        list_price: money(slot.price),
        your_price: price,
        discount_percent: discount?.percent ?? null,
        typical_retail: product?.typical_retail ?? null,
      });
    }
  }

  return {
    name: machine.name,
    location: machine.location,
    rows: machine.rows,
    columns: machine.columns,
    slot_capacity: machine.slot_capacity,
    day: machine.day,
    now: new Date().toISOString(),
    weather: machine.weather,
    out_of_service: machine.out_of_service === true,
    slots,
    units_sold: machine.units_sold ?? 0,
    last_cycle: machine.last_cycle ?? null,
    daily_message: machine.daily_message ?? null,
  };
}

/**
 * The finances, shown publicly. Part of the point of the site is that you can
 * watch the machine's balance while you talk it into discounts.
 */
export function publicFinances(machine, products) {
  const inventoryValue = [...machine.storage, ...machine.slots].reduce(
    (sum, item) => sum + item.quantity * inventoryCostOf(products, item.product),
    0
  );

  return {
    balance: money(machine.finances.balance),
    starting_balance: money(machine.finances.starting_balance),
    total_revenue: money(machine.finances.total_revenue),
    total_expenses: money(machine.finances.total_expenses),
    profit: money(machine.finances.total_revenue - machine.finances.total_expenses),
    inventory_value: money(inventoryValue),
    net_worth: money(machine.finances.balance + inventoryValue),
    units_in_machine: machine.slots.reduce((s, x) => s + x.quantity, 0),
    units_in_storage: machine.storage.reduce((s, x) => s + x.quantity, 0),
    pending_orders: machine.orders.pending.length,
    day: machine.day,
  };
}
