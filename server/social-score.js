/**
 * Social score — how engaged a user has been with the machine.
 *
 * Three signals, each normalised to [0, 1] before weighting:
 *
 *   rewards   (40%) — total social-reward dollars earned, capped at a generous ceiling.
 *                      This is the strongest signal because rewards are curator-granted:
 *                      the concierge only pays out for jokes, ideas, or feedback it
 *                      genuinely valued, so they cannot be inflated by spam.
 *
 *   threads   (35%) — number of distinct conversation threads started.
 *                      Breadth of engagement: someone who keeps coming back scores higher
 *                      than someone who dumped 200 messages into one sitting.
 *
 *   messages  (25%) — total customer turns across all threads, capped to reduce spam gaming.
 *
 * The final score is an integer 0–100 plus a named tier label.
 */

import { GRANT_TYPES } from './grants.js';
import { readStoreUnlocked } from './conversations.js';

// Normalisation ceilings — hitting these earns full marks on that axis.
const REWARD_CAP   = 20;   // $20 in social rewards → 1.0
const THREADS_CAP  = 10;   // 10 distinct conversations → 1.0
const MESSAGES_CAP = 60;   // 60 customer turns → 1.0

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

const TIERS = [
  { at: 80, label: 'Legend' },
  { at: 60, label: 'Regular' },
  { at: 35, label: 'Familiar' },
  { at: 10, label: 'Newcomer' },
  { at:  0, label: 'Stranger' },
];

/**
 * Compute the social score for one user.
 *
 * @param {object} grants  - The full grants store (grants.grants[]).
 * @param {number} userId  - The user whose score to compute.
 * @param {number} userId  - Used to load conversation history.
 * @returns {{ score: number, label: string, parts: object }}
 */
export function computeSocialScore(grants, userId) {
  // ── Rewards axis ─────────────────────────────────────────────────────────
  const totalRewards = grants.grants
    .filter(g => g.type === GRANT_TYPES.SOCIAL_REWARD && g.user_id === userId)
    .reduce((sum, g) => sum + (g.amount ?? 0), 0);

  const rewardPart = clamp01(totalRewards / REWARD_CAP);

  // ── Conversation axes ─────────────────────────────────────────────────────
  // Read synchronously — this is only ever called inside a transact() or a
  // route that doesn't hold any other lock, so there's no deadlock risk.
  const convStore = readStoreUnlocked(userId);
  const threadCount = convStore.conversations.length;

  const totalMessages = convStore.conversations.reduce((sum, conv) => {
    return sum + conv.messages.filter(m => m.role === 'customer').length;
  }, 0);

  const threadPart  = clamp01(threadCount  / THREADS_CAP);
  const messagePart = clamp01(totalMessages / MESSAGES_CAP);

  // ── Composite ─────────────────────────────────────────────────────────────
  const score = Math.round(
    (rewardPart * 0.40 + threadPart * 0.35 + messagePart * 0.25) * 100
  );

  const { label } = TIERS.find(t => score >= t.at);

  return {
    score,
    label,
    parts: {
      rewards: Math.round(rewardPart * 100),
      threads: Math.round(threadPart * 100),
      messages: Math.round(messagePart * 100),
    },
  };
}
