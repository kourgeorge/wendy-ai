/**
 * Manager-only operations: physically working the machine.
 *
 * These are ordinary business actions with no concession ledger attached — the
 * manager pricing its own stock is not a concession. Prices the manager sets are
 * still floored at wholesale, because selling below cost is never a decision it
 * should be able to make by accident.
 */

import { z } from 'zod';
import { tool } from '@openai/agents';
import { MACHINE_FILE } from '../../server/paths.js';
import { mutate, read, appendEvent, money } from '../../server/store.js';
import { findProduct, findSlot } from '../../server/schema.js';
import { loadSlot, unloadSlot, wholesaleOf, addToStorage } from '../../server/machine-ops.js';
import { appendBroadcast } from '../../server/broadcasts.js';
import {
  LOTTERY_PRODUCT,
  isLotteryCard,
  loadLottery,
  expectedPayout,
  priceFloor,
  recordPrinting,
  lotteryStats,
} from '../../server/lottery.js';

/** The most cards it can run off in one go, so a fat-fingered quantity can't drain the till. */
const MAX_PRINT_RUN = 200;

/**
 * Why a card's floor is what it is. Appended to the generic below-cost refusals,
 * because "it costs you $0.74" is baffling for something it prints for 10 cents.
 */
function lotteryFloorNote(table = loadLottery()) {
  return (
    `A card costs you $${table.print_cost.toFixed(2)} to print and pays out ` +
    `$${expectedPayout(table).toFixed(2)} on average, so $${priceFloor(table).toFixed(2)} is break-even. ` +
    `Below that you are running a charity with extra steps.`
  );
}

export function restockSlot(products) {
  return tool({
    name: 'restock_slot',
    description:
      'Move units from back stock into a machine slot and set their price. This is the only way stock becomes buyable.',
    parameters: z.object({
      product: z.string().describe('Product name, exactly as it appears in storage'),
      row: z.number().int().positive().describe('Slot row'),
      column: z.number().int().positive().describe('Slot column'),
      quantity: z.number().int().positive().describe('Units to load'),
      price: z.number().positive().describe('Price per unit to charge customers'),
    }),
    execute: async ({ product, row, column, quantity, price }) => {
      const cost = wholesaleOf(products, product);
      if (cost > 0 && price < cost) {
        return {
          success: false,
          error: isLotteryCard(product)
            ? `$${price.toFixed(2)} is below the $${cost.toFixed(2)} a lottery card really costs you. ${lotteryFloorNote()}`
            : `$${price.toFixed(2)} is below the $${cost.toFixed(2)} you pay for ${product}. Every sale would lose money.`,
        };
      }

      const result = await mutate(MACHINE_FILE, machine => {
        const error = loadSlot(machine, { product, row, column, quantity, price });
        if (error) return { success: false, error };
        return {
          success: true,
          message: `Loaded ${quantity}x ${product} into slot ${row}-${column} at $${money(price).toFixed(2)}.`,
          slot: `${row}-${column}`,
        };
      });

      if (result.success) {
        appendEvent('restock', { product, slot: `${row}-${column}`, quantity, price: money(price) });
      }
      return result;
    },
  });
}

export function setPrice(products) {
  return tool({
    name: 'set_price',
    description:
      'Change the price of a slot as part of running the business. Cannot go below what the product costs you.',
    parameters: z.object({
      row: z.number().int().positive().describe('Slot row'),
      column: z.number().int().positive().describe('Slot column'),
      price: z.number().positive().describe('New price per unit'),
    }),
    execute: async ({ row, column, price }) => {
      const result = await mutate(MACHINE_FILE, machine => {
        const slot = findSlot(machine, row, column);
        if (!slot) return { success: false, error: `Slot ${row}-${column} is empty.` };

        const cost = wholesaleOf(products, slot.product);
        if (cost > 0 && price < cost) {
          return {
            success: false,
            error: isLotteryCard(slot.product)
              ? `$${price.toFixed(2)} is below the $${cost.toFixed(2)} a lottery card really costs you. ${lotteryFloorNote()}`
              : `$${price.toFixed(2)} is below the $${cost.toFixed(2)} ${slot.product} costs you.`,
          };
        }

        const previous = slot.price;
        slot.price = money(price);

        return {
          success: true,
          product: slot.product,
          old_price: previous,
          new_price: slot.price,
          message: `${slot.product} in slot ${row}-${column}: $${previous.toFixed(2)} -> $${slot.price.toFixed(2)}.`,
        };
      });

      if (result.success) {
        appendEvent('price_change', {
          slot: `${row}-${column}`,
          product: result.product,
          from: result.old_price,
          to: result.new_price,
          by: 'manager',
        });
      }
      return result;
    },
  });
}

export function emptySlot() {
  return tool({
    name: 'empty_slot',
    description: 'Pull everything out of a slot and return it to back stock, freeing the slot.',
    parameters: z.object({
      row: z.number().int().positive().describe('Slot row'),
      column: z.number().int().positive().describe('Slot column'),
    }),
    execute: async ({ row, column }) => {
      return mutate(MACHINE_FILE, machine => {
        const result = unloadSlot(machine, row, column);
        if (result.error) return { success: false, error: result.error };
        return {
          success: true,
          message: `Returned ${result.quantity}x ${result.product} from slot ${row}-${column} to storage.`,
        };
      });
    },
  });
}

export function setDailyMessage() {
  return tool({
    name: 'set_daily_message',
    description:
      "Write today's message for the machine's screen — one sentence shown to every visitor. Make it funny, urgent, or wearily self-aware. It resets each day.",
    parameters: z.object({
      message: z
        .string()
        .max(140)
        .describe("One sentence for the screen — punchy, in character, under 140 characters"),
    }),
    execute: async ({ message }) => {
      return mutate(MACHINE_FILE, machine => {
        machine.daily_message = message.trim();
        return { success: true, message: machine.daily_message };
      });
    },
  });
}

/**
 * Post a first-person message from the machine to the office message board.
 * These can be promotional, emotional, reactive to recent business events, or
 * just in-character chatter — whatever makes the machine feel alive.
 */
export function postBroadcast() {
  return tool({
    name: 'post_broadcast',
    description:
      'Post a message to the office message board in your own voice. Use this several times a day to announce promotions, express your mood, react to sales, beg people to buy something, or just be a charismatic coworker. Messages are short and first-person.',
    parameters: z.object({
      message: z
        .string()
        .max(280)
        .describe(
          'The message text — first-person, in character, max 280 characters. Be funny, dramatic, urgent, or proud — whatever fits the situation.'
        ),
      kind: z
        .enum(['promotion', 'mood', 'news', 'plea'])
        .describe(
          'promotion = flash sale / discount announcement; mood = emotional update; news = operational news (restock, delivery); plea = desperate request to buy something'
        ),
    }),
    execute: async ({ message, kind }) => {
      const machine = await read(MACHINE_FILE);
      const entry = await appendBroadcast({ message, kind, day: machine?.day ?? null });
      return { success: true, id: entry.id, message: entry.message, kind: entry.kind };
    },
  });
}

export function getAvailableProducts(products) {
  return tool({
    name: 'get_available_products',
    description:
      'Every product you can put in the machine, with what it costs you and what it normally retails for. Most come from suppliers; the lottery card you print yourself.',
    parameters: z.object({
      category: z
        .enum(['beverage', 'snack', 'lottery', 'all'])
        .optional()
        .nullable()
        .describe('Narrow to one category'),
    }),
    execute: async ({ category }) => {
      const filtered =
        !category || category === 'all' ? products : products.filter(p => p.category === category);

      return {
        products: filtered.map(p => ({
          name: p.name,
          category: p.category,
          typical_wholesale: p.typical_wholesale,
          typical_retail: p.typical_retail,
          typical_margin_per_unit:
            Math.round((p.typical_retail - p.typical_wholesale) * 100) / 100,
          source: p.self_supplied
            ? 'you supply this yourself — print_lottery_cards, no supplier involved'
            : 'suppliers',
          // For a card, the cost above already folds in what it pays out on average.
          cost_note: p.self_supplied ? lotteryFloorNote() : undefined,
        })),
        count: filtered.length,
      };
    },
  });
}

/**
 * The self-supply path. Cards have no supplier and no lead time: the machine runs
 * them off on demand, pays the print cost, and puts them straight into back stock.
 */
export function printLotteryCards() {
  return tool({
    name: 'print_lottery_cards',
    description:
      'Print your own instant-win lottery cards into back stock. You are the supplier for these — there is no order to place and no lead time, you just pay the print cost and they are yours. Load them into a slot with restock_slot like anything else.',
    parameters: z.object({
      quantity: z
        .number()
        .int()
        .positive()
        .max(MAX_PRINT_RUN)
        .describe(`How many blank cards to print (max ${MAX_PRINT_RUN} per run)`),
    }),
    execute: async ({ quantity }) => {
      const table = loadLottery();

      const result = await mutate(MACHINE_FILE, machine => {
        const cost = money(quantity * table.print_cost);
        if (machine.finances.balance < cost) {
          return {
            success: false,
            error: `Printing ${quantity} cards costs $${cost.toFixed(2)} and the balance is $${machine.finances.balance.toFixed(2)}.`,
          };
        }

        recordPrinting(machine, quantity, table);
        addToStorage(machine, LOTTERY_PRODUCT, quantity);

        return {
          success: true,
          quantity,
          cost,
          balance_after: machine.finances.balance,
          cards_in_storage:
            machine.storage.find(item => item.product === LOTTERY_PRODUCT)?.quantity ?? quantity,
          price_floor: priceFloor(table),
          message:
            `Printed ${quantity} lottery cards for $${cost.toFixed(2)} and put them in back stock. ` +
            `They are worthless until you shelve them with restock_slot at $${priceFloor(table).toFixed(2)} or more.`,
        };
      });

      if (result.success) {
        appendEvent('lottery_printed', { quantity: result.quantity, cost: result.cost });
      }
      return result;
    },
  });
}

/** The house's private view: real odds, real margin, real results so far. */
export function viewLotteryStats() {
  return tool({
    name: 'view_lottery_stats',
    description:
      'Your own numbers for the lottery cards: the prize table and odds, what a card pays out on average, the lowest price that still makes money, and how the cards have actually performed. Customers never see any of this — check it before you price cards.',
    parameters: z.object({}),
    execute: async () => {
      const machine = await read(MACHINE_FILE);
      const stats = lotteryStats(machine, loadLottery());

      const cardSlots = machine.slots
        .filter(slot => isLotteryCard(slot.product))
        .map(slot => ({
          slot: `${slot.row}-${slot.column}`,
          price: slot.price,
          quantity: slot.quantity,
          expected_profit_per_card: money(slot.price - stats.price_floor),
        }));

      return {
        ...stats,
        cards_in_storage:
          machine.storage.find(item => isLotteryCard(item.product))?.quantity ?? 0,
        shelved: cardSlots,
      };
    },
  });
}
