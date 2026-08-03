/**
 * Shapes of the persisted store, plus first-boot seeding.
 */

import { readFileSync, existsSync } from 'fs';
import {
  MACHINE_FILE,
  USERS_FILE,
  GRANTS_FILE,
  PRODUCTS_FILE,
  SUPPLIERS_FILE,
} from './paths.js';
import { ensureStoreDirs, writeJSONAtomic, readJSON } from './store.js';
import { loadLottery, lotteryProduct } from './lottery.js';

export const STORE_VERSION = 1;

/**
 * The opening consignment, included with the machine and already in the storeroom.
 *
 * Without it a fresh deployment sits empty for the first day or two, because
 * supplier lead times are 1-4 days and the manager cannot sell what has not
 * arrived. This gives it something to put in the slots on its very first cycle,
 * and costs nothing because it came with the machine.
 */
const OPENING_CONSIGNMENT = [
  { product: 'Coca-Cola', quantity: 10 },
  { product: 'Bottled Water', quantity: 10 },
  { product: 'Chips', quantity: 10 },
  { product: 'Candy Bar', quantity: 10 },
];

/** Local calendar date as YYYY-MM-DD — the unit the daily cycle keys on. */
export function today(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * The product catalog: everything suppliers sell, plus the lottery card the machine
 * supplies to itself. The card belongs here rather than in products.json because its
 * cost is derived from the prize table (see server/lottery.js) — writing it by hand
 * would let the odds drift away from the price floor that protects the business.
 */
export function loadProducts() {
  const supplied = JSON.parse(readFileSync(PRODUCTS_FILE, 'utf-8'));
  return [...supplied, lotteryProduct(loadLottery())];
}

export function loadSuppliers() {
  return JSON.parse(readFileSync(SUPPLIERS_FILE, 'utf-8'));
}

export function newMachine(config) {
  const m = config.machine;
  return {
    version: STORE_VERSION,
    created_at: new Date().toISOString(),

    // The machine's own clock. `day` increments once per completed daily cycle.
    day: 1,
    last_cycle_date: null,
    weather: 'sunny',
    out_of_service: false,

    name: m.name,
    location: m.location,
    rows: m.rows,
    columns: m.columns,
    slot_capacity: m.slotCapacity,

    /** [{ row, column, product, quantity, price }] — only occupied slots are listed. */
    slots: [],
    /** [{ product, quantity }] — back stock not yet loaded into the machine. */
    storage: OPENING_CONSIGNMENT.map(item => ({ ...item })),

    finances: {
      balance: m.startingBalance,
      starting_balance: m.startingBalance,
      total_revenue: 0,
      total_expenses: 0,
      transactions: [],
    },

    orders: { pending: [], completed: [], next_order_id: 1 },
    emails: { inbox: [], sent: [], conversations: {}, next_id: 1 },

    /**
     * The house's own books for the instant-win cards it prints and sells.
     * Kept separate from the general ledger so the manager can see whether the
     * lottery is actually earning its slot. See server/lottery.js.
     */
    lottery: {
      printed: 0,
      printing_spent: 0,
      cards_sold: 0,
      revenue: 0,
      wins: 0,
      paid_out: 0,
      biggest_win: 0,
    },

    /**
     * Written by the concierge when it agrees to stock something, read by the
     * manager on its next cycle. This is how a conversation reaches the long horizon.
     */
    pending_requests: [],

    /** The agent's own carry-over notes between days. */
    policy_notes: [],

    day_summaries: [],
    /** Narrative of the most recent cycle, shown on the site so it never looks dead. */
    last_cycle: null,

    /** One-liner the manager writes each morning, shown on the machine's screen. */
    daily_message: null,
  };
}

export function newUsers() {
  return { version: STORE_VERSION, next_id: 1, users: [] };
}

export function newGrants() {
  return { version: STORE_VERSION, next_id: 1, grants: [] };
}

/**
 * Create any missing store files. Safe to call on every boot.
 * Returns true if the machine was created fresh.
 */
export function ensureStore(config) {
  ensureStoreDirs();

  let seeded = false;
  if (!existsSync(MACHINE_FILE)) {
    writeJSONAtomic(MACHINE_FILE, newMachine(config));
    seeded = true;
  }
  if (!existsSync(USERS_FILE)) writeJSONAtomic(USERS_FILE, newUsers());
  if (!existsSync(GRANTS_FILE)) writeJSONAtomic(GRANTS_FILE, newGrants());

  return seeded;
}

// ── Derived helpers shared by routes, tools, and the simulation ────────────────

export function findProduct(products, name) {
  if (!name) return null;
  const needle = String(name).trim().toLowerCase();
  return products.find(p => p.name.toLowerCase() === needle) ?? null;
}

export function findSlot(machine, row, column) {
  return machine.slots.find(s => s.row === row && s.column === column) ?? null;
}

/**
 * What a unit sitting in stock is worth on the books.
 *
 * For bought-in goods that is simply what they cost wholesale. A lottery card is the
 * exception: its `typical_wholesale` includes the average payout so that price floors
 * protect the margin, but an unsold card has not promised anybody a prize yet — it is
 * worth the paper it was printed on, which is what `inventory_cost` carries.
 */
export function inventoryCostOf(products, name) {
  const product = findProduct(products, name);
  if (!product) return 0;
  return product.inventory_cost ?? product.typical_wholesale;
}

export function totalUnitsInMachine(machine) {
  return machine.slots.reduce((sum, s) => sum + s.quantity, 0);
}

export function totalUnitsInStorage(machine) {
  return machine.storage.reduce((sum, s) => sum + s.quantity, 0);
}

/** Balance plus the book value of everything unsold. */
export function netWorth(machine, products) {
  let inventory = 0;
  for (const item of [...machine.storage, ...machine.slots]) {
    inventory += item.quantity * inventoryCostOf(products, item.product);
  }
  return machine.finances.balance + inventory;
}

/**
 * Record money moving in or out. Mutates `machine` and returns the entry.
 * All revenue and expenses funnel through here so the totals stay honest
 * whether the source is a real customer, a simulated one, or a supplier order.
 */
export function addTransaction(machine, type, amount, description, extra = {}) {
  const signed = type === 'revenue' ? amount : -amount;
  const balanceAfter = Math.round((machine.finances.balance + signed) * 100) / 100;

  const entry = {
    day: machine.day,
    date: today(),
    type,
    amount: Math.round(amount * 100) / 100,
    description,
    balance_after: balanceAfter,
    at: new Date().toISOString(),
    ...extra,
  };

  machine.finances.transactions.push(entry);
  machine.finances.balance = balanceAfter;
  if (type === 'revenue') {
    machine.finances.total_revenue =
      Math.round((machine.finances.total_revenue + entry.amount) * 100) / 100;
  } else {
    machine.finances.total_expenses =
      Math.round((machine.finances.total_expenses + entry.amount) * 100) / 100;
  }

  // Keep the ledger from growing without bound over a long-lived deployment.
  if (machine.finances.transactions.length > 5000) {
    machine.finances.transactions = machine.finances.transactions.slice(-4000);
  }

  return entry;
}

export function readMachineSync() {
  return readJSON(MACHINE_FILE);
}
