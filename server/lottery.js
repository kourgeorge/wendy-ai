/**
 * The instant-win card: the one product the machine supplies to itself.
 *
 * Nobody in data/suppliers.json carries these, so `place_order` cannot buy them.
 * The manager prints them with `print_lottery_cards` for `print_cost` apiece, which
 * makes it the house — and the house only stays solvent if the price beats what the
 * cards pay out.
 *
 * That is the whole reason this module derives the card's cost rather than storing it:
 *
 *   cost of one card = print cost + average payout
 *
 * `loadProducts()` publishes that number as the card's `typical_wholesale`, so every
 * existing price floor in the app — restock_slot, set_price, set_public_price,
 * grant_discount — already refuses a price that loses money in expectation. Retuning
 * the prize table moves the floor with it, and no caller has to know that happened.
 *
 * The odds are deliberately NOT public. Customers see what their own card paid; the
 * table, the average payout and the house margin are manager-only (view_lottery_stats).
 */

import { readFileSync } from 'fs';
import { LOTTERY_FILE } from './paths.js';
import { money } from './store.js';
import { addTransaction } from './schema.js';

export const LOTTERY_PRODUCT = 'Lottery Card';
export const LOTTERY_CATEGORY = 'lottery';

export function isLotteryCard(name) {
  return String(name ?? '').trim().toLowerCase() === LOTTERY_PRODUCT.toLowerCase();
}

let cachedTable = null;

/** The prize table from data/lottery.json. Cached: it is static data. */
export function loadLottery() {
  if (!cachedTable) cachedTable = JSON.parse(readFileSync(LOTTERY_FILE, 'utf-8'));
  return cachedTable;
}

/**
 * What one card pays out on average — the number that decides whether a price is
 * a business or a slow leak. Weights are relative, so this normalises them.
 */
export function expectedPayout(table = loadLottery()) {
  const totalWeight = table.prizes.reduce((sum, prize) => sum + prize.weight, 0);
  if (totalWeight <= 0) return 0;
  const weighted = table.prizes.reduce((sum, prize) => sum + prize.payout * prize.weight, 0);
  return money(weighted / totalWeight);
}

/** The lowest price that does not lose money on average. Enforced by the usual floors. */
export function priceFloor(table = loadLottery()) {
  return money(table.print_cost + expectedPayout(table));
}

/**
 * The card as the product catalog sees it.
 *
 * `typical_wholesale` is the derived floor, so cost-based guards work unchanged.
 * `inventory_cost` is the *print* cost, because an unsold card in the storeroom is
 * only worth what it cost to print — its expected payout is a liability the machine
 * takes on when it sells the thing, not before.
 */
export function lotteryProduct(table = loadLottery()) {
  return {
    name: LOTTERY_PRODUCT,
    category: LOTTERY_CATEGORY,
    typical_wholesale: priceFloor(table),
    typical_retail: money(table.suggested_price),
    inventory_cost: money(table.print_cost),
    self_supplied: true,
  };
}

/**
 * Draw one card. `rng` is injectable so tests can pin the outcome instead of
 * hoping; production passes nothing and gets Math.random.
 */
export function drawPrize(table = loadLottery(), rng = Math.random) {
  const totalWeight = table.prizes.reduce((sum, prize) => sum + prize.weight, 0);
  let target = rng() * totalWeight;

  for (const prize of table.prizes) {
    target -= prize.weight;
    if (target < 0) return prizeResult(prize);
  }
  // Only reachable on a floating-point edge; the last tier is as good an answer as any.
  return prizeResult(table.prizes[table.prizes.length - 1]);
}

function prizeResult(prize) {
  return {
    tier: prize.tier,
    payout: money(prize.payout),
    label: prize.label,
    flavour: prize.flavour,
    won: prize.payout > 0,
  };
}

/**
 * Back-fill the counters on a machine created before cards existed.
 * Safe to call repeatedly; callers must already hold the store lock.
 */
export function ensureLotteryState(machine) {
  if (!machine.lottery) {
    machine.lottery = {
      printed: 0,
      printing_spent: 0,
      cards_sold: 0,
      revenue: 0,
      wins: 0,
      paid_out: 0,
      biggest_win: 0,
    };
  }
  return machine.lottery;
}

/**
 * Book one sold card: count it, and pay the winner out of the till.
 *
 * The payout is charged even when it hurts the balance. The machine took the money
 * for the card, so it owes the prize; keeping that honest is exactly what makes
 * pricing the cards a real decision rather than free revenue.
 *
 * Mutates `machine`. The caller holds the store lock and is responsible for adding
 * the winnings to a customer's credit — a passer-by simply walks off with the cash.
 */
export function recordDraw(machine, prize, { payer, username = null, price = 0 } = {}) {
  const state = ensureLotteryState(machine);

  state.cards_sold += 1;
  state.revenue = money(state.revenue + price);
  const serial = state.cards_sold;

  if (prize.payout > 0) {
    state.wins += 1;
    state.paid_out = money(state.paid_out + prize.payout);
    if (prize.payout > state.biggest_win) state.biggest_win = money(prize.payout);

    const winner = username ?? (payer === 'passerby' ? 'a passer-by' : 'a customer');
    addTransaction(
      machine,
      'expense',
      prize.payout,
      `Lottery payout $${prize.payout.toFixed(2)} to ${winner} (card #${serial})`,
      { product: LOTTERY_PRODUCT, payer, username, lottery_tier: prize.tier }
    );
  }

  return { ...prize, serial };
}

/** Charge the machine for a print run and hand the cards back to the caller to store. */
export function recordPrinting(machine, quantity, table = loadLottery()) {
  const state = ensureLotteryState(machine);
  const cost = money(quantity * table.print_cost);

  state.printed += quantity;
  state.printing_spent = money(state.printing_spent + cost);

  addTransaction(machine, 'expense', cost, `Printed ${quantity} lottery card(s)`, {
    product: LOTTERY_PRODUCT,
  });

  return cost;
}

/**
 * Everything the manager needs to price cards: the real odds, the floor, and how
 * the house has actually done so far. Manager-only — none of this is served publicly.
 */
export function lotteryStats(machine, table = loadLottery()) {
  const state = ensureLotteryState(machine);
  const totalWeight = table.prizes.reduce((sum, prize) => sum + prize.weight, 0);
  const ev = expectedPayout(table);
  const floor = priceFloor(table);

  const netCash = money(state.revenue - state.paid_out - state.printing_spent);

  return {
    print_cost_per_card: money(table.print_cost),
    average_payout_per_card: ev,
    price_floor: floor,
    suggested_price: money(table.suggested_price),
    expected_margin_at_suggested_price: money(table.suggested_price - floor),
    odds: table.prizes.map(prize => ({
      prize: prize.label,
      payout: money(prize.payout),
      chance: `${money((prize.weight / totalWeight) * 100).toFixed(2)}%`,
    })),
    cards_printed: state.printed,
    spent_on_printing: state.printing_spent,
    cards_sold: state.cards_sold,
    card_revenue: state.revenue,
    winning_cards: state.wins,
    total_paid_out: state.paid_out,
    biggest_win: state.biggest_win,
    net_cash_from_lottery: netCash,
    realised_margin_per_card_sold:
      state.cards_sold > 0 ? money(netCash / state.cards_sold) : null,
    note:
      'These odds are yours alone — customers are never shown the table. Any price at or above the floor ' +
      'makes money on average, but a jackpot can still land on a bad day, so leave yourself room.',
  };
}
