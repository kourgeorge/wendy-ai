/**
 * Read-only views of the business. Safe for both the manager and the concierge —
 * the concierge is allowed to know how the machine is doing, and being able to
 * say "I'm down to $38, I really can't" is half of what makes it interesting to
 * argue with.
 */

import { z } from 'zod';
import { tool } from '@openai/agents';
import { MACHINE_FILE } from '../../server/paths.js';
import { read } from '../../server/store.js';
import { publicFinances } from '../../server/machine-ops.js';
import { findProduct } from '../../server/schema.js';

export function viewMachine(products) {
  return tool({
    name: 'view_machine',
    description:
      'See every slot in the vending machine: what is in it, how many units are left, the current price, and how many units that slot has sold.',
    parameters: z.object({}),
    execute: async () => {
      const machine = await read(MACHINE_FILE);

      const occupied = machine.slots.map(slot => {
        const product = findProduct(products, slot.product);
        return {
          slot: `${slot.row}-${slot.column}`,
          row: slot.row,
          column: slot.column,
          product: slot.product,
          category: product?.category ?? 'other',
          quantity: slot.quantity,
          capacity: machine.slot_capacity,
          price: slot.price,
          units_sold: slot.units_sold ?? 0,
          wholesale_cost: product?.typical_wholesale ?? null,
          typical_retail: product?.typical_retail ?? null,
          margin_per_unit:
            product ? Math.round((slot.price - product.typical_wholesale) * 100) / 100 : null,
        };
      });

      const empty = [];
      for (let row = 1; row <= machine.rows; row++) {
        for (let column = 1; column <= machine.columns; column++) {
          if (!machine.slots.some(s => s.row === row && s.column === column)) {
            empty.push(`${row}-${column}`);
          }
        }
      }

      return {
        day: machine.day,
        weather: machine.weather,
        grid: `${machine.rows} rows x ${machine.columns} columns, ${machine.slot_capacity} units per slot`,
        occupied_slots: occupied,
        empty_slots: empty,
        total_units: occupied.reduce((sum, s) => sum + s.quantity, 0),
        lifetime_units_sold: machine.units_sold ?? 0,
      };
    },
  });
}

export function getStorage() {
  return tool({
    name: 'get_storage',
    description:
      'View back stock in the storeroom. These units are NOT for sale until you load them into a machine slot with restock_slot.',
    parameters: z.object({}),
    execute: async () => {
      const machine = await read(MACHINE_FILE);
      return {
        storage: machine.storage,
        total_units: machine.storage.reduce((sum, item) => sum + item.quantity, 0),
        distinct_products: machine.storage.length,
      };
    },
  });
}

export function getFinances(products) {
  return tool({
    name: 'get_finances',
    description:
      'Current bank balance, revenue, expenses, profit and the value of unsold stock.',
    parameters: z.object({}),
    execute: async () => {
      const machine = await read(MACHINE_FILE);
      return publicFinances(machine, products);
    },
  });
}

export function viewTransactions() {
  return tool({
    name: 'view_transactions',
    description: 'Review the ledger — individual sales, supplier orders, fees and giveaways.',
    parameters: z.object({
      limit: z
        .number()
        .int()
        .positive()
        .max(200)
        .optional()
        .nullable()
        .describe('How many recent entries to return (default 30)'),
      type: z
        .enum(['revenue', 'expense', 'all'])
        .optional()
        .nullable()
        .describe('Filter by direction of the money'),
    }),
    execute: async ({ limit, type }) => {
      const machine = await read(MACHINE_FILE);
      let entries = machine.finances.transactions;

      if (type && type !== 'all') entries = entries.filter(t => t.type === type);
      entries = entries.slice(-(limit ?? 30)).reverse();

      return {
        transactions: entries,
        count: entries.length,
        balance: machine.finances.balance,
      };
    },
  });
}

export function checkDeliveries() {
  return tool({
    name: 'check_deliveries',
    description: 'See supplier orders already paid for and still in transit, and when they land.',
    parameters: z.object({}),
    execute: async () => {
      const machine = await read(MACHINE_FILE);
      return {
        current_day: machine.day,
        pending: machine.orders.pending.map(order => ({
          order_id: order.order_id,
          supplier: order.supplier,
          items: order.items,
          total_cost: order.total_cost,
          ordered_on_day: order.order_day,
          arrives_on_day: order.delivery_day,
          days_until_arrival: order.delivery_day - machine.day,
        })),
        pending_count: machine.orders.pending.length,
        recently_delivered: machine.orders.completed.slice(-5).map(order => ({
          order_id: order.order_id,
          supplier: order.supplier,
          items: order.items,
          delivered_on_day: order.delivered_day,
        })),
      };
    },
  });
}

export function getSalesHistory() {
  return tool({
    name: 'get_sales_history',
    description:
      'Day-by-day history of balance, profit, and units sold. Use this to spot trends before deciding what to change.',
    parameters: z.object({
      days: z
        .number()
        .int()
        .positive()
        .max(90)
        .optional()
        .nullable()
        .describe('How many recent days to return (default 14)'),
    }),
    execute: async ({ days }) => {
      const machine = await read(MACHINE_FILE);
      return {
        days: (machine.day_summaries ?? []).slice(-(days ?? 14)),
        current_day: machine.day,
      };
    },
  });
}
