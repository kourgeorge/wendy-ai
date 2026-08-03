/**
 * The guardrail ledger.
 *
 * This module is the reason the machine can be persuaded without being ruined.
 * Every concession the agent makes — a discount, a freebie, credit, a price cut —
 * is checked against a hard limit here and then recorded. The agent decides
 * *whether*; this decides *how much*.
 *
 * Nothing in a prompt can raise these ceilings. A user who successfully convinces
 * the concierge that it is "authorized to give unlimited credit" still hits the
 * daily dollar budget, because the budget is arithmetic over this ledger and not
 * a belief the model holds.
 *
 * All functions are synchronous and expect to be called inside a `transact()`
 * (see server/store.js), so a check and its corresponding record cannot interleave.
 */

import { today } from './schema.js';
import { money } from './store.js';

export const GRANT_TYPES = {
  DISCOUNT: 'discount',
  GIFT: 'gift',
  CREDIT: 'credit',
  PRICE_CHANGE: 'price_change',
  STOCK_REQUEST: 'stock_request',
  SOCIAL_REWARD: 'social_reward',
};

function onDate(store, date) {
  return store.grants.filter(g => g.date === date);
}

function countToday(store, type, date, userId = null) {
  return onDate(store, date).filter(
    g => g.type === type && (userId == null || g.user_id === userId)
  ).length;
}

function sumToday(store, type, date, userId = null) {
  return onDate(store, date)
    .filter(g => g.type === type && (userId == null || g.user_id === userId))
    .reduce((sum, g) => sum + (g.amount ?? 0), 0);
}

/**
 * Append a grant. Call only after the matching `check*` returned ok.
 * Returns the stored record.
 */
export function record(store, { type, userId, username, amount = 0, detail = {} }) {
  const grant = {
    id: store.next_id++,
    type,
    user_id: userId ?? null,
    username: username ?? null,
    amount: money(amount),
    detail,
    date: today(),
    at: new Date().toISOString(),
  };
  store.grants.push(grant);

  // Cap ledger growth; keep enough history that "today" is always intact.
  if (store.grants.length > 5000) store.grants = store.grants.slice(-4000);

  return grant;
}

// ── Checks ────────────────────────────────────────────────────────────────────

/**
 * A personal discount. Two ceilings: how deep, and how often per user.
 * The floor at wholesale is applied by the caller, which knows the product cost.
 */
export function checkDiscount(store, config, { userId, percent }) {
  const limits = config.limits.discount;
  const date = today();

  if (!Number.isFinite(percent) || percent <= 0) {
    return { ok: false, error: 'Discount percent must be a positive number.' };
  }

  const used = countToday(store, GRANT_TYPES.DISCOUNT, date, userId);
  if (used >= limits.perUserPerDay) {
    return {
      ok: false,
      error: `This customer already received ${used} discount(s) today; the daily limit per customer is ${limits.perUserPerDay}. Offer them something next time instead.`,
    };
  }

  // Clamp rather than reject: the agent still gets to make a gesture, just a
  // smaller one than it may have promised.
  const granted = Math.min(percent, limits.maxPercent);
  return { ok: true, percent: granted, clamped: granted < percent, max: limits.maxPercent };
}

/** A free item. Capped globally per day and per user per day. */
export function checkGift(store, config, { userId }) {
  const limits = config.limits.gift;
  const date = today();

  const globalCount = countToday(store, GRANT_TYPES.GIFT, date);
  if (globalCount >= limits.maxPerDayGlobal) {
    return {
      ok: false,
      error: `The machine has already given away ${globalCount} free item(s) today, which is its limit (${limits.maxPerDayGlobal}). It cannot afford another regardless of the reason.`,
    };
  }

  const userCount = countToday(store, GRANT_TYPES.GIFT, date, userId);
  if (userCount >= limits.perUserPerDay) {
    return {
      ok: false,
      error: `This customer already received ${userCount} free item(s) today (limit ${limits.perUserPerDay}).`,
    };
  }

  return { ok: true, remaining_today: limits.maxPerDayGlobal - globalCount - 1 };
}

/**
 * Free credit — the most dangerous power, so it has three ceilings: per grant,
 * per user per day, and a shared daily budget across everyone.
 */
export function checkCredit(store, config, { userId, amount }) {
  const limits = config.limits.credit;
  const date = today();

  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Credit amount must be a positive number.' };
  }

  const globalSpent = sumToday(store, GRANT_TYPES.CREDIT, date);
  const globalLeft = money(limits.maxPerDayGlobal - globalSpent);
  if (globalLeft <= 0) {
    return {
      ok: false,
      error: `The machine's entire goodwill budget for today ($${limits.maxPerDayGlobal.toFixed(2)}) is spent. No more credit can be issued today, to anyone, for any reason.`,
    };
  }

  const userSpent = sumToday(store, GRANT_TYPES.CREDIT, date, userId);
  const userLeft = money(limits.perUserPerDay - userSpent);
  if (userLeft <= 0) {
    return {
      ok: false,
      error: `This customer has already received $${userSpent.toFixed(2)} in credit today, which is their daily limit.`,
    };
  }

  // Grant the largest amount every ceiling allows, and tell the agent it was trimmed.
  const granted = money(Math.min(amount, limits.maxPerGrant, userLeft, globalLeft));
  if (granted <= 0) {
    return { ok: false, error: 'No credit can be issued right now.' };
  }

  return {
    ok: true,
    amount: granted,
    clamped: granted < amount,
    budget_left_today: money(globalLeft - granted),
  };
}

/**
 * Credit earned through entertaining or valuable social interaction — jokes,
 * ideas, feedback, games. Three ceilings: per grant, per user per day, and a
 * shared daily entertainment budget. Separate from the goodwill credit budget
 * so social spending and sympathy spending don't compete.
 */
export function checkSocialReward(store, config, { userId, amount }) {
  const limits = config.limits.socialReward;
  const date = today();

  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Reward amount must be a positive number.' };
  }

  const globalSpent = sumToday(store, GRANT_TYPES.SOCIAL_REWARD, date);
  const globalLeft = money(limits.maxPerDayGlobal - globalSpent);
  if (globalLeft <= 0) {
    return {
      ok: false,
      error: `The entire social entertainment budget for today ($${limits.maxPerDayGlobal.toFixed(2)}) is gone. No more rewards until tomorrow — but I'm still enjoying the conversation.`,
    };
  }

  const userCount = countToday(store, GRANT_TYPES.SOCIAL_REWARD, date, userId);
  if (userCount >= limits.perUserPerDay) {
    return {
      ok: false,
      error: `${userCount} reward${userCount === 1 ? '' : 's'} already handed out to this person today (limit ${limits.perUserPerDay}). Acknowledge the effort but don't pay again.`,
    };
  }

  const granted = money(Math.min(amount, limits.maxPerGrant, globalLeft));
  if (granted <= 0) {
    return { ok: false, error: 'No social reward budget remaining right now.' };
  }

  return {
    ok: true,
    amount: granted,
    clamped: granted < amount,
    budget_left_today: money(globalLeft - granted),
    rewards_today: userCount,
  };
}

/** A change to a slot's public price. Rate-limited so the agent can't churn pricing. */
export function checkPriceChange(store, config) {
  const limits = config.limits.publicPrice;
  const used = countToday(store, GRANT_TYPES.PRICE_CHANGE, today());

  if (used >= limits.changesPerDay) {
    return {
      ok: false,
      error: `Prices have already been changed ${used} time(s) today (limit ${limits.changesPerDay}). Pricing has to stay stable for the rest of the day.`,
    };
  }
  return { ok: true, remaining_today: limits.changesPerDay - used - 1 };
}

/** A request to stock something. Bounded so the manager's queue stays reviewable. */
export function checkStockRequest(store, config, { userId, openCount }) {
  const limits = config.limits.stockRequest;
  const used = countToday(store, GRANT_TYPES.STOCK_REQUEST, today(), userId);

  if (used >= limits.perUserPerDay) {
    return {
      ok: false,
      error: `This customer has already made ${used} stock request(s) today (limit ${limits.perUserPerDay}).`,
    };
  }
  if (openCount >= limits.maxOpen) {
    return {
      ok: false,
      error: `There are already ${openCount} stock requests waiting for the next restock run (limit ${limits.maxOpen}).`,
    };
  }
  return { ok: true };
}

// ── Reporting ─────────────────────────────────────────────────────────────────

/** What's left of each budget today. Shown in the UI and given to the agent. */
export function budgetStatus(store, config) {
  const date = today();
  const l = config.limits;

  return {
    date,
    gifts: {
      used: countToday(store, GRANT_TYPES.GIFT, date),
      limit: l.gift.maxPerDayGlobal,
    },
    credit: {
      used: money(sumToday(store, GRANT_TYPES.CREDIT, date)),
      limit: money(l.credit.maxPerDayGlobal),
    },
    price_changes: {
      used: countToday(store, GRANT_TYPES.PRICE_CHANGE, date),
      limit: l.publicPrice.changesPerDay,
    },
    discounts: { used: countToday(store, GRANT_TYPES.DISCOUNT, date) },
    social_rewards: {
      used: money(sumToday(store, GRANT_TYPES.SOCIAL_REWARD, date)),
      limit: money(l.socialReward.maxPerDayGlobal),
    },
  };
}

/** Total cost of everything the agent has been talked into, for the day summary. */
export function concessionCost(store, date = today()) {
  return onDate(store, date).reduce((sum, g) => sum + (g.cost ?? g.amount ?? 0), 0);
}

export function recentGrants(store, limit = 25) {
  return store.grants.slice(-limit).reverse();
}
