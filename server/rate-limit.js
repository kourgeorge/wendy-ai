/**
 * In-memory sliding-window rate limiter.
 *
 * Deliberately not persisted: it exists to blunt bursts and runaway loops, and a
 * restart clearing it is fine. The limits that actually protect the machine's money
 * live in server/grants.js and are persisted.
 */

const buckets = new Map(); // key -> number[] of timestamps

export function hit(key, { max, windowMs }) {
  const now = Date.now();
  const cutoff = now - windowMs;

  const timestamps = (buckets.get(key) ?? []).filter(t => t > cutoff);

  if (timestamps.length >= max) {
    timestamps.sort((a, b) => a - b);
    const retryAfterMs = timestamps[0] + windowMs - now;
    buckets.set(key, timestamps);
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
  }

  timestamps.push(now);
  buckets.set(key, timestamps);
  return { ok: true, remaining: max - timestamps.length };
}

/** Express middleware helper. `keyFn` defaults to the client IP. */
export function limiter({ max, windowMs, keyFn = req => req.ip, message }) {
  return (req, res, next) => {
    const result = hit(`${req.baseUrl}${req.path}:${keyFn(req)}`, { max, windowMs });
    if (!result.ok) {
      res
        .status(429)
        .json({ error: message ?? 'Slow down a moment.', retry_after: result.retryAfterSeconds });
      return;
    }
    next();
  };
}

// Periodically drop empty buckets so a long-lived process doesn't leak keys.
const sweep = setInterval(() => {
  const now = Date.now();
  for (const [key, timestamps] of buckets) {
    if (!timestamps.some(t => t > now - 3_600_000)) buckets.delete(key);
  }
}, 600_000);
sweep.unref();
