/**
 * Weather, as a small Markov chain. It exists to give demand a reason to vary
 * day to day, so the agent has something to react to.
 *
 * Ported from the old benchmark's simulation, unchanged in substance.
 */

const TRANSITIONS = {
  sunny: { sunny: 0.6, cloudy: 0.2, hot: 0.15, cold: 0.05 },
  cloudy: { sunny: 0.3, cloudy: 0.4, rainy: 0.2, cold: 0.1 },
  rainy: { cloudy: 0.5, rainy: 0.3, sunny: 0.2 },
  hot: { hot: 0.5, sunny: 0.4, cloudy: 0.1 },
  cold: { cold: 0.5, cloudy: 0.3, sunny: 0.2 },
};

const DEMAND_MULTIPLIER = {
  sunny: 1.0,
  cloudy: 0.9,
  rainy: 0.7,
  hot: 1.3, // people want drinks
  cold: 0.8, // fewer people out
};

/** Deterministic per-day, so the same day always produces the same weather. */
function seededRandom(seed) {
  const x = Math.sin(seed) * 10_000;
  return x - Math.floor(x);
}

export function nextWeather(machine) {
  const current = machine.weather ?? 'sunny';
  const transitions = TRANSITIONS[current] ?? TRANSITIONS.sunny;
  const random = seededRandom(42 + machine.day);

  let cumulative = 0;
  for (const [weather, probability] of Object.entries(transitions)) {
    cumulative += probability;
    if (random < cumulative) return weather;
  }
  return current;
}

export function weatherDemandMultiplier(weather) {
  return DEMAND_MULTIPLIER[weather] ?? 1.0;
}
