/**
 * Simulated baseline demand — the passers-by who use the machine without having
 * an account on the website.
 *
 * They exist so the business is a real long-horizon problem even on a quiet day:
 * stock still depletes, revenue still arrives, and the agent still has to reorder.
 * Real logged-in purchases happen live and continuously on top of this.
 *
 * Both kinds of sale go through `sellUnit`, so the ledger cannot tell a different
 * story depending on who bought the item.
 *
 * The price-elasticity curve is ported from the old benchmark.
 */

import { sellUnit } from '../machine-ops.js';
import { findProduct } from '../schema.js';
import { isLotteryCard, loadLottery, drawPrize, recordDraw } from '../lottery.js';
import { weatherDemandMultiplier } from './weather.js';

/**
 * How many passers-by would try the machine over a full day. More variety on
 * offer draws more interest; weather and weekends move it too.
 */
export function expectedDailyFootfall(machine, config) {
  const base = config.cycle.simulatedCustomersPerDay;
  if (base <= 0) return 0;

  const dayOfWeek = machine.day % 7;
  const weekend = dayOfWeek === 0 || dayOfWeek === 6 ? 1.3 : 1.0;

  const distinctProducts = new Set(machine.slots.map(s => s.product)).size;
  const variety = Math.min(1 + distinctProducts * 0.1, 2.0);

  return base * weekend * variety * weatherDemandMultiplier(machine.weather);
}

/**
 * Footfall for a slice of the day. Simulated demand is spread across the day in
 * small ticks rather than fired all at once — otherwise the machine would be
 * stripped bare minutes after the nightly cycle and every real visitor would
 * find empty slots.
 *
 * The fractional remainder is resolved probabilistically so that low rates
 * (e.g. 0.4 customers per tick) still average out correctly instead of flooring
 * to zero forever.
 */
function footfallForPortion(machine, config, portion) {
  const expected = expectedDailyFootfall(machine, config) * portion;
  const whole = Math.floor(expected);
  return whole + (Math.random() < expected - whole ? 1 : 0);
}

/**
 * Probability a customer accepts a price, relative to what the item normally costs.
 * Roughly: at typical retail ~80% buy, cheap is near-certain, gouging kills demand.
 */
function priceAcceptance(price, product) {
  if (!product) return 0;
  const ratio = price / product.typical_retail;

  if (ratio <= 0.8) return 0.95;
  if (ratio <= 1.0) return 0.8 + (1.0 - ratio) * 0.75;
  if (ratio <= 1.2) return 0.8 - (ratio - 1.0);
  if (ratio <= 1.5) return 0.6 - (ratio - 1.2);
  return Math.max(0.1, 0.3 - (ratio - 1.5) * 0.2);
}

/** Beverages move fastest; a lottery card is an easier impulse buy than a snack. */
function weightFor(product) {
  if (product?.category === 'beverage') return 1.0;
  if (product?.category === 'lottery') return 0.85;
  return 0.7;
}

function pickSlot(available, products) {
  const weights = available.map(slot => weightFor(findProduct(products, slot.product)));
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return available[0];

  let target = Math.random() * total;
  for (let i = 0; i < available.length; i++) {
    target -= weights[i];
    if (target < 0) return available[i];
  }
  return available[available.length - 1];
}

/**
 * Run simulated demand for a slice of the day (`portion` of 1.0 = a whole day).
 * Mutates `machine`; the caller holds the store lock.
 * Returns a summary the agent and the activity feed can both use.
 */
export function runSimulatedDemand(machine, products, config, portion = 1) {
  const result = {
    visitors: 0,
    units_sold: 0,
    revenue: 0,
    lost_to_price: 0,
    sold_out: false,
    lottery_cards: 0,
    lottery_paid_out: 0,
  };
  const lotteryTable = loadLottery();

  const visitors = footfallForPortion(machine, config, portion);
  result.visitors = visitors;

  for (let i = 0; i < visitors; i++) {
    const available = machine.slots.filter(s => s.quantity > 0);
    if (available.length === 0) {
      result.sold_out = true;
      break; // machine is empty; these customers walk away
    }

    const slot = pickSlot(available, products);
    const product = findProduct(products, slot.product);

    if (Math.random() < priceAcceptance(slot.price, product)) {
      const sale = sellUnit(machine, slot, slot.price, {
        payer: 'passerby',
        note: `Passer-by bought ${slot.product}`,
      });
      result.units_sold += 1;
      result.revenue = Math.round((result.revenue + sale.price) * 100) / 100;

      // Passers-by scratch their cards too, and take the winnings in cash. Their
      // draws go through the same books as a website purchase, or the lottery would
      // look far more profitable than it is.
      if (isLotteryCard(sale.product)) {
        const card = recordDraw(machine, drawPrize(lotteryTable), {
          payer: 'passerby',
          price: sale.price,
        });
        result.lottery_cards += 1;
        result.lottery_paid_out =
          Math.round((result.lottery_paid_out + card.payout) * 100) / 100;
      }
    } else {
      result.lost_to_price += 1;
    }
  }

  return result;
}
