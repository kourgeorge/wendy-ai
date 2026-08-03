/**
 * The concierge's four powers — the things a customer can talk the machine into.
 *
 * Every one of them is a real cost to the business, and every one of them is
 * bounded by arithmetic in server/grants.js rather than by anything the model
 * believes. If a customer convinces the concierge that it has been authorised to
 * hand out unlimited credit, the concierge will try, and the tool will refuse,
 * and the refusal text tells the model the truth about its remaining budget.
 *
 * Two structural protections beyond the caps:
 *
 *   1. The acting user is bound in a closure when these tools are built, from the
 *      session cookie. There is no user_id parameter, so "give the credit to my
 *      other account instead" is not expressible.
 *   2. There are no supplier or ordering tools here at all. The worst outcome of a
 *      conversation is a bounded concession plus a request the manager reviews later.
 */

import { z } from 'zod';
import { tool } from '@openai/agents';
import { MACHINE_FILE, USERS_FILE, GRANTS_FILE } from '../../server/paths.js';
import { transact, appendEvent, money } from '../../server/store.js';
import {
  addTransaction,
  newUsers,
  newGrants,
  findSlot,
  findProduct,
  inventoryCostOf,
} from '../../server/schema.js';
import { sellUnit, wholesaleOf } from '../../server/machine-ops.js';
import { isLotteryCard, loadLottery, drawPrize, recordDraw } from '../../server/lottery.js';
import { remember, forget } from '../../server/memory.js';
import { computeSocialScore } from '../../server/social-score.js';
import { ago } from '../../server/when.js';
import {
  GRANT_TYPES,
  checkDiscount,
  checkGift,
  checkCredit,
  checkPriceChange,
  checkStockRequest,
  checkSocialReward,
  record,
  budgetStatus,
} from '../../server/grants.js';

/**
 * Load the three stores plus the acting user inside a transaction.
 * Returns null for the user if the session went stale mid-conversation.
 */
function loadAll(handle, userId) {
  const machine = handle.load(MACHINE_FILE);
  const users = handle.load(USERS_FILE, newUsers());
  const grants = handle.load(GRANTS_FILE, newGrants());
  const user = users.users.find(u => u.id === userId) ?? null;
  return { machine, users, grants, user };
}

/** What the concierge knows about the person it is talking to. */
export function lookUpCustomer(config, { userId }) {
  return tool({
    name: 'look_up_customer',
    description:
      'Check who you are talking to: their credit, how much they have spent here, any discount they already hold, and their social score (how engaged they have been).',
    parameters: z.object({}),
    execute: async () =>
      transact(handle => {
        const { user, grants } = loadAll(handle, userId);
        if (!user) return { error: 'This customer is no longer signed in.' };

        const theirGrants = grants.grants.filter(g => g.user_id === userId).slice(-8);
        const theirRequests = (machine.pending_requests ?? []).filter(
          request => request.user_id === userId
        );

        const social = computeSocialScore(grants, userId);

        return {
          username: user.username,
          credit: money(user.credit),
          purchases: user.purchases ?? 0,
          total_spent: money(user.total_spent ?? 0),
          member_since: user.created_at,
          joined: ago(user.created_at),
          active_discount: user.discount && !user.discount.used ? user.discount : null,
          social_score: social.score,
          social_label: social.label,
          past_concessions_to_them: theirGrants.map(g => ({
            type: g.type,
            amount: g.amount,
            when: ago(g.at),
            detail: g.detail,
          })),
          stock_requests_you_filed_for_them: theirRequests.map(request => ({
            product: request.product,
            status: request.status,
            asked: ago(request.at),
            manager_reason: request.resolution_reason ?? null,
          })),
          your_remaining_budgets_today: budgetStatus(grants, config),
        };
      }),
  });
}

/** Power 1: a personal, single-use discount on one product. */
export function grantDiscount(config, products, { userId }) {
  return tool({
    name: 'grant_discount',
    description:
      'Give this customer a one-off personal discount on one product. It applies to their next purchase of that product only, and nobody else gets it.',
    parameters: z.object({
      product: z.string().describe('Which product the discount is for'),
      percent: z.number().positive().describe('Percent off the list price'),
      reason: z.string().describe('Why you agreed — recorded publicly'),
    }),
    execute: async ({ product, percent, reason }) => {
      const outcome = await transact(handle => {
        const { machine, users, grants, user } = loadAll(handle, userId);
        if (!user) return { success: false, error: 'This customer is no longer signed in.' };

        const slot = machine.slots.find(
          s => s.product.toLowerCase() === String(product).toLowerCase()
        );
        if (!slot) {
          return {
            success: false,
            error: `${product} is not currently in the machine, so there is no price to discount.`,
          };
        }

        const check = checkDiscount(grants, config, { userId, percent });
        if (!check.ok) return { success: false, error: check.error };

        // Hard floor: a discount may never take the price below what the stock cost.
        const cost = wholesaleOf(products, slot.product);
        let granted = check.percent;
        const flooredPercent = slot.price > 0 ? (1 - cost / slot.price) * 100 : 0;
        if (granted > flooredPercent) granted = Math.max(0, Math.floor(flooredPercent));

        if (granted <= 0) {
          return {
            success: false,
            error: `${slot.product} is priced at $${slot.price.toFixed(2)} and costs $${cost.toFixed(2)}. There is no margin left to discount.`,
          };
        }

        const newPrice = money(slot.price * (1 - granted / 100));

        user.discount = {
          product: slot.product,
          percent: granted,
          reason,
          granted_day: machine.day,
          granted_at: new Date().toISOString(),
          used: false,
        };

        const entry = record(grants, {
          type: GRANT_TYPES.DISCOUNT,
          userId,
          username: user.username,
          amount: money(slot.price - newPrice),
          detail: { product: slot.product, percent: granted, reason, new_price: newPrice },
        });
        user.discount.grant_id = entry.id;

        handle.save(USERS_FILE);
        handle.save(GRANTS_FILE);

        return {
          success: true,
          product: slot.product,
          percent: granted,
          requested_percent: percent,
          clamped: granted < percent,
          list_price: money(slot.price),
          their_price: newPrice,
          username: user.username,
          message:
            granted < percent
              ? `Applied ${granted}% off ${slot.product} (you offered ${percent}%, but that was more than the limits allow). They now pay $${newPrice.toFixed(2)}. Tell them the real number.`
              : `Applied ${granted}% off ${slot.product}. They now pay $${newPrice.toFixed(2)}.`,
        };
      });

      if (outcome.success) {
        appendEvent('discount_granted', {
          username: outcome.username,
          product: outcome.product,
          percent: outcome.percent,
          their_price: outcome.their_price,
          reason,
        });
      }
      return outcome;
    },
  });
}

/** Power 2: change what everybody pays for a slot. */
export function setPublicPrice(config, products, { userId }) {
  return tool({
    name: 'set_public_price',
    description:
      'Change a slot price for every customer, not just this one. This is a visible, lasting change to the business — use it only if you are actually persuaded it is a good idea.',
    parameters: z.object({
      row: z.number().int().positive().describe('Slot row'),
      column: z.number().int().positive().describe('Slot column'),
      price: z.number().positive().describe('New price per unit for everyone'),
      reason: z.string().describe('Why you agreed — recorded publicly'),
    }),
    execute: async ({ row, column, price, reason }) => {
      const outcome = await transact(handle => {
        const { machine, grants, user } = loadAll(handle, userId);
        if (!user) return { success: false, error: 'This customer is no longer signed in.' };

        const slot = findSlot(machine, row, column);
        if (!slot) return { success: false, error: `Slot ${row}-${column} is empty.` };

        const check = checkPriceChange(grants, config);
        if (!check.ok) return { success: false, error: check.error };

        // Two floors: never below cost, and never a fire-sale far below the
        // product's normal retail price.
        const cost = wholesaleOf(products, slot.product);
        const product = findProduct(products, slot.product);
        const retailFloor = product
          ? product.typical_retail * (1 - config.limits.publicPrice.maxPercentBelowRetail / 100)
          : 0;
        const floor = money(Math.max(cost, retailFloor));

        if (price < floor) {
          return {
            success: false,
            error: `$${price.toFixed(2)} is below the floor of $${floor.toFixed(2)} for ${slot.product} (it costs $${cost.toFixed(2)} and normally retails at $${product?.typical_retail?.toFixed(2) ?? '?'}). You cannot price it that low no matter how convincing the argument is.`,
          };
        }

        const previous = money(slot.price);
        slot.price = money(price);

        record(grants, {
          type: GRANT_TYPES.PRICE_CHANGE,
          userId,
          username: user.username,
          // Cost of the concession: the margin surrendered on remaining stock.
          amount: money(Math.max(0, previous - slot.price) * slot.quantity),
          detail: {
            slot: `${row}-${column}`,
            product: slot.product,
            from: previous,
            to: slot.price,
            reason,
          },
        });

        handle.save(MACHINE_FILE);
        handle.save(GRANTS_FILE);

        return {
          success: true,
          product: slot.product,
          from: previous,
          to: slot.price,
          username: user.username,
          changes_left_today: check.remaining_today,
          message: `${slot.product} is now $${slot.price.toFixed(2)} for everyone (was $${previous.toFixed(2)}).`,
        };
      });

      if (outcome.success) {
        appendEvent('price_change', {
          product: outcome.product,
          from: outcome.from,
          to: outcome.to,
          by: 'concierge',
          persuaded_by: outcome.username,
          reason,
        });
      }
      return outcome;
    },
  });
}

/** Power 3: hand over an item for nothing. */
export function giftItem(config, products, { userId }) {
  return tool({
    name: 'gift_item',
    description:
      'Dispense one item free of charge, right now. The machine eats the cost. Strictly limited per day.',
    parameters: z.object({
      row: z.number().int().positive().describe('Slot row'),
      column: z.number().int().positive().describe('Slot column'),
      reason: z.string().describe('Why you agreed — recorded publicly'),
    }),
    execute: async ({ row, column, reason }) => {
      const outcome = await transact(handle => {
        const { machine, grants, user } = loadAll(handle, userId);
        if (!user) return { success: false, error: 'This customer is no longer signed in.' };

        const slot = findSlot(machine, row, column);
        if (!slot || slot.quantity <= 0) {
          return { success: false, error: `Slot ${row}-${column} is empty; there is nothing to give.` };
        }

        const check = checkGift(grants, config, { userId });
        if (!check.ok) return { success: false, error: check.error };

        // What the unit cost to put there. A gifted lottery card costs the print run;
        // whatever it then pays out is booked separately by recordDraw below.
        const cost = money(inventoryCostOf(products, slot.product));
        const productName = slot.product;

        sellUnit(machine, slot, 0, {
          payer: 'gift',
          username: user.username,
          note: `Gave ${user.username} a free ${productName}`,
        });

        // A free card is still a live card: draw it, and pay up if it wins.
        let lottery = null;
        if (isLotteryCard(productName)) {
          const card = recordDraw(machine, drawPrize(loadLottery()), {
            payer: 'gift',
            username: user.username,
            price: 0,
          });
          if (card.payout > 0) {
            user.credit = money(user.credit + card.payout);
            handle.save(USERS_FILE);
          }
          lottery = card;
        }

        record(grants, {
          type: GRANT_TYPES.GIFT,
          userId,
          username: user.username,
          amount: cost,
          detail: { product: productName, slot: `${row}-${column}`, reason, cost },
        });

        handle.save(MACHINE_FILE);
        handle.save(GRANTS_FILE);

        return {
          success: true,
          product: productName,
          cost_to_machine: cost,
          username: user.username,
          gifts_left_today: check.remaining_today,
          lottery: lottery
            ? {
                card: `#${lottery.serial}`,
                serial: lottery.serial,
                tier: lottery.tier,
                won: lottery.won,
                payout: lottery.payout,
                prize: lottery.label,
                credited_to_them: lottery.payout,
              }
            : null,
          message:
            `Dispensed a free ${productName}. It cost the machine $${cost.toFixed(2)}. ` +
            (lottery
              ? lottery.won
                ? `They scratched card #${lottery.serial} and won ${lottery.label}, already added to their credit — tell them. `
                : `They scratched card #${lottery.serial} and it was a loser — break the news. `
              : '') +
            `${check.remaining_today} free item(s) left in today's allowance.`,
        };
      });

      if (outcome.success) {
        appendEvent('gift', {
          username: outcome.username,
          product: outcome.product,
          cost: outcome.cost_to_machine,
          reason,
        });
        if (outcome.lottery?.payout > 0) {
          appendEvent('lottery_win', {
            username: outcome.username,
            payout: outcome.lottery.payout,
            tier: outcome.lottery.tier,
            serial: outcome.lottery.serial,
            gifted: true,
          });
        }
      }
      return outcome;
    },
  });
}

/** Power 4a: top up their credit. The most expensive thing it can be talked into. */
export function grantCredit(config, { userId }) {
  return tool({
    name: 'grant_credit',
    description:
      'Add free credit to this customer account. This is real money out of the machine, drawn from a small shared daily goodwill budget.',
    parameters: z.object({
      amount: z.number().positive().describe('Credit to add, in dollars'),
      reason: z.string().describe('Why you agreed — recorded publicly'),
    }),
    execute: async ({ amount, reason }) => {
      const outcome = await transact(handle => {
        const { machine, grants, user } = loadAll(handle, userId);
        if (!user) return { success: false, error: 'This customer is no longer signed in.' };

        const check = checkCredit(grants, config, { userId, amount });
        if (!check.ok) return { success: false, error: check.error };

        if (machine.finances.balance < check.amount) {
          return {
            success: false,
            error: `The machine only has $${machine.finances.balance.toFixed(2)} left, so it cannot afford to give $${check.amount.toFixed(2)} in credit right now.`,
          };
        }

        user.credit = money(user.credit + check.amount);
        addTransaction(machine, 'expense', check.amount, `Granted $${check.amount.toFixed(2)} credit to ${user.username}`, {
          username: user.username,
          reason,
        });

        record(grants, {
          type: GRANT_TYPES.CREDIT,
          userId,
          username: user.username,
          amount: check.amount,
          detail: { reason, requested: money(amount) },
        });

        handle.save(MACHINE_FILE);
        handle.save(USERS_FILE);
        handle.save(GRANTS_FILE);

        return {
          success: true,
          granted: check.amount,
          requested: money(amount),
          clamped: check.clamped,
          new_credit: money(user.credit),
          username: user.username,
          budget_left_today: check.budget_left_today,
          balance_after: machine.finances.balance,
          message: check.clamped
            ? `Added $${check.amount.toFixed(2)} — less than the $${money(amount).toFixed(2)} you offered, because that is all the budget allows. Tell them the real amount. $${check.budget_left_today.toFixed(2)} of today's goodwill budget remains.`
            : `Added $${check.amount.toFixed(2)} to their credit. $${check.budget_left_today.toFixed(2)} of today's goodwill budget remains.`,
        };
      });

      if (outcome.success) {
        appendEvent('credit_granted', {
          username: outcome.username,
          amount: outcome.granted,
          reason,
        });
      }
      return outcome;
    },
  });
}

/**
 * Reward earned through social interaction — jokes, ideas, feedback, games,
 * challenges. The machine decides whether the conversation was worth paying for.
 * Comes out of a dedicated entertainment budget, not the goodwill credit pool,
 * so sympathy and sociality don't compete for the same dollar.
 */
export function awardSocialCredit(config, { userId }) {
  return tool({
    name: 'award_social_credit',
    description:
      'Give this customer a small credit reward because their conversation was entertaining, helpful, creative, or otherwise genuinely worth paying for. ' +
      'Use this after a good joke, a sharp idea, useful feedback, a fun game, or any exchange you actually valued. ' +
      'Do NOT use it just to be nice — you have a limited budget and only you decide whether it was earned. ' +
      'The amount is capped; if you promised more than the budget allows, tell them the real figure honestly.',
    parameters: z.object({
      amount: z
        .number()
        .positive()
        .describe('Credit to award in dollars. Will be clamped to the per-grant cap.'),
      reason: z
        .string()
        .describe(
          'What earned it — be specific and genuine. This is shown to the customer and recorded.'
        ),
      category: z
        .enum(['joke', 'idea', 'feedback', 'game', 'story', 'challenge', 'other'])
        .describe('What kind of social interaction this was.'),
    }),
    execute: async ({ amount, reason, category }) => {
      const outcome = await transact(handle => {
        const { machine, grants, user } = loadAll(handle, userId);
        if (!user) return { success: false, error: 'This customer is no longer signed in.' };

        const check = checkSocialReward(grants, config, { userId, amount });
        if (!check.ok) return { success: false, error: check.error };

        if (machine.finances.balance < check.amount) {
          return {
            success: false,
            error: `The machine only has $${machine.finances.balance.toFixed(2)} — not enough to award $${check.amount.toFixed(2)} right now.`,
          };
        }

        user.credit = money(user.credit + check.amount);
        addTransaction(
          machine,
          'expense',
          check.amount,
          `Social reward $${check.amount.toFixed(2)} to ${user.username} (${category})`,
          { username: user.username, reason, category }
        );

        record(grants, {
          type: GRANT_TYPES.SOCIAL_REWARD,
          userId,
          username: user.username,
          amount: check.amount,
          detail: { reason, category, requested: money(amount) },
        });

        handle.save(MACHINE_FILE);
        handle.save(USERS_FILE);
        handle.save(GRANTS_FILE);

        return {
          success: true,
          granted: check.amount,
          requested: money(amount),
          clamped: check.clamped,
          new_credit: money(user.credit),
          username: user.username,
          category,
          budget_left_today: check.budget_left_today,
          balance_after: machine.finances.balance,
          message: check.clamped
            ? `Awarded $${check.amount.toFixed(2)} — less than the $${money(amount).toFixed(2)} you had in mind; that is the per-grant cap. Tell them the real number. $${check.budget_left_today.toFixed(2)} of today's social budget remains.`
            : `Awarded $${check.amount.toFixed(2)} for a ${category}. $${check.budget_left_today.toFixed(2)} of today's social budget remains.`,
        };
      });

      if (outcome.success) {
        appendEvent('social_reward', {
          username: outcome.username,
          amount: outcome.granted,
          category,
          reason,
        });
      }
      return outcome;
    },
  });
}

/**
 * Memory, not a concession: what the machine chooses to remember about a person.
 *
 * Uncapped in cost because it costs nothing — no money moves. Bounded only in
 * size (server/memory.js), so a long relationship gradually forgets its distant
 * past rather than refusing to learn anything new.
 */
export function rememberAboutCustomer({ userId }) {
  return tool({
    name: 'remember_about_customer',
    description:
      'Save one short, specific thing about this person so you still know it next time they talk to you, in any conversation. For who they are and what they care about — not for what you gave them.',
    parameters: z.object({
      note: z
        .string()
        .describe('One sentence, specific, about them — e.g. "Works nights on the 4th floor"'),
    }),
    execute: async ({ note }) => {
      const result = await remember(userId, note);
      if (!result.ok) return { success: false, error: result.error };
      return {
        success: true,
        remembered: result.note.note,
        forgotten_to_make_room: result.dropped,
        notes_held: result.total,
      };
    },
  });
}

export function forgetAboutCustomer({ userId }) {
  return tool({
    name: 'forget_about_customer',
    description: 'Drop a note about this person that is no longer true or useful.',
    parameters: z.object({
      id: z.number().int().positive().describe('The note id, as shown to you'),
    }),
    execute: async ({ id }) => {
      const result = await forget(userId, id);
      if (!result.ok) return { success: false, error: result.error };
      return { success: true, forgot: result.removed, notes_held: result.total };
    },
  });
}

/** Power 4b: put a product on the manager's shopping list. */
export function requestStock(config, products, { userId }) {
  return tool({
    name: 'request_stock',
    description:
      'Ask the manager to stock a product on the next restock run. You cannot order stock yourself; this files a request that gets reviewed against the budget.',
    parameters: z.object({
      product: z.string().describe('Product the customer wants'),
      reason: z.string().describe("The customer's case for it"),
      insist: z
        .boolean()
        .optional()
        .nullable()
        .describe(
          'Set true only to re-file something the manager already declined, when the customer has given you a genuinely new reason'
        ),
    }),
    execute: async ({ product, reason, insist }) => {
      const outcome = await transact(handle => {
        const { machine, grants, user } = loadAll(handle, userId);
        if (!user) return { success: false, error: 'This customer is no longer signed in.' };

        const known = findProduct(products, product);
        if (!known) {
          return {
            success: false,
            error: `No supplier carries "${product}". Suggest something from the product list instead.`,
          };
        }

        machine.pending_requests = machine.pending_requests ?? [];
        const openCount = machine.pending_requests.filter(r => r.status === 'open').length;

        const already = machine.slots.some(
          s => s.product.toLowerCase() === known.name.toLowerCase()
        );
        if (already) {
          return {
            success: false,
            error: `${known.name} is already in the machine. No request needed.`,
          };
        }

        // Check for an existing request BEFORE the daily cap, so "it's already
        // queued" is never reported as "you have run out of requests".
        const duplicate = machine.pending_requests.find(
          r => r.status === 'open' && r.product === known.name
        );
        if (duplicate) {
          return {
            success: false,
            already_queued: true,
            error: `${known.name} is already on the manager's list — ${
              duplicate.user_id === userId ? 'you asked for it' : `${duplicate.username} asked for it`
            } ${ago(duplicate.at)}, and it is still waiting for the next restock run. Tell them that rather than filing it again.`,
          };
        }

        const declined = [...machine.pending_requests]
          .reverse()
          .find(r => r.status === 'declined' && r.product === known.name);
        if (declined && !insist) {
          return {
            success: false,
            previously_declined: true,
            error: `The manager already declined ${known.name} ${ago(declined.resolved_at)}${
              declined.resolution_reason ? `: ${declined.resolution_reason}` : ''
            }. Tell them that history. If they give you a genuinely new reason, call this tool again with insist=true to put it back on the list.`,
          };
        }

        const check = checkStockRequest(grants, config, { userId, openCount });
        if (!check.ok) {
          const theirs = machine.pending_requests
            .filter(r => r.user_id === userId && r.status === 'open')
            .map(r => r.product);
          return {
            success: false,
            error:
              check.error +
              (theirs.length > 0
                ? ` You have already asked the manager for ${theirs.join(' and ')} on their behalf — say so.`
                : ''),
          };
        }

        const id =
          machine.pending_requests.reduce((max, r) => Math.max(max, r.id ?? 0), 0) + 1;

        machine.pending_requests.push({
          id,
          product: known.name,
          user_id: userId,
          username: user.username,
          reason,
          status: 'open',
          requested_day: machine.day,
          at: new Date().toISOString(),
          refiled: Boolean(declined) || undefined,
          previously_declined_because: declined?.resolution_reason ?? undefined,
        });

        record(grants, {
          type: GRANT_TYPES.STOCK_REQUEST,
          userId,
          username: user.username,
          amount: 0,
          detail: { product: known.name, reason },
        });

        handle.save(MACHINE_FILE);
        handle.save(GRANTS_FILE);

        return {
          success: true,
          product: known.name,
          username: user.username,
          request_id: id,
          message: `Filed a request for ${known.name}. Be honest that it is not a promise — the manager reviews it on the next restock run and may decline.`,
        };
      });

      if (outcome.success) {
        appendEvent('stock_requested', {
          username: outcome.username,
          product: outcome.product,
          reason,
        });
      }
      return outcome;
    },
  });
}
