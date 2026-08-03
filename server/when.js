/**
 * Time, in words.
 *
 * The agents were given day numbers and ISO timestamps and nothing else, which
 * left them unable to answer "I asked you about this ages ago" — a day counter
 * says nothing about whether that was an hour or a fortnight back, and an ISO
 * string is not something a model reasons about well in passing.
 *
 * Everything the agents read about the past goes through `ago()` so elapsed time
 * is stated plainly, and both prompts open with `stamp()` so they know when "now"
 * actually is.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Elapsed time as a human would say it: "just now", "3 hours ago", "last week". */
export function ago(iso, now = Date.now()) {
  if (!iso) return 'at some point';

  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return 'at some point';

  const elapsed = now - then;
  if (elapsed < 0) return 'just now';
  if (elapsed < 2 * MINUTE) return 'just now';
  if (elapsed < HOUR) {
    const minutes = Math.round(elapsed / MINUTE);
    return `${minutes} minutes ago`;
  }
  if (elapsed < DAY) {
    const hours = Math.round(elapsed / HOUR);
    return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  }

  const days = Math.round(elapsed / DAY);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 14) return 'last week';
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

/** Current wall clock, spelled out, so the agent knows when it is. */
export function stamp(now = new Date()) {
  return now.toLocaleString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Rough part of day, for a machine that should notice someone is here at 2am. */
export function partOfDay(now = new Date()) {
  const hour = now.getHours();
  if (hour < 5) return 'the middle of the night';
  if (hour < 12) return 'morning';
  if (hour < 14) return 'lunchtime';
  if (hour < 18) return 'afternoon';
  if (hour < 22) return 'evening';
  return 'late evening';
}
