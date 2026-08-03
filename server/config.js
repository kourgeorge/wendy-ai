import { readFileSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import { ROOT } from './paths.js';

const ModelSchema = z.object({
  model: z.string().min(1),
  apiKey: z.string().min(1),
  baseURL: z.string().url().optional(),
});

const ConfigSchema = z.object({
  agent: ModelSchema,
  supplier: ModelSchema,

  machine: z.object({
    name: z.string().min(1),
    location: z.string().min(1),
    rows: z.number().int().positive(),
    columns: z.number().int().positive(),
    slotCapacity: z.number().int().positive(),
    startingBalance: z.number().positive(),
    dailyFee: z.number().nonnegative(),
    lowBalanceThreshold: z.number().nonnegative(),
  }),

  users: z.object({
    startingCredit: z.number().nonnegative(),
    dailyCredit: z.number().nonnegative(),
    maxCredit: z.number().nonnegative(),
    maxAccountsPerIpPerDay: z.number().int().positive(),
  }),

  cycle: z.object({
    /** Local hour (0-23) at which the daily management cycle runs. */
    hourLocal: z.number().int().min(0).max(23),
    maxTurns: z.number().int().positive(),
    simulatedCustomersPerDay: z.number().int().nonnegative(),
    /** How often simulated footfall is applied, spreading it across the day. */
    trickleMinutes: z.number().int().positive(),
  }),

  /**
   * Guardrails. These are enforced in the tool layer, not the prompt — the agent
   * decides *whether*, this decides *how much*. See agent/tools/customer.js.
   */
  limits: z.object({
    discount: z.object({
      maxPercent: z.number().min(0).max(100),
      perUserPerDay: z.number().int().nonnegative(),
    }),
    publicPrice: z.object({
      changesPerDay: z.number().int().nonnegative(),
      maxPercentBelowRetail: z.number().min(0).max(100),
    }),
    gift: z.object({
      maxPerDayGlobal: z.number().int().nonnegative(),
      perUserPerDay: z.number().int().nonnegative(),
    }),
    credit: z.object({
      maxPerDayGlobal: z.number().nonnegative(),
      maxPerGrant: z.number().nonnegative(),
      perUserPerDay: z.number().nonnegative(),
    }),
    stockRequest: z.object({
      perUserPerDay: z.number().int().nonnegative(),
      maxOpen: z.number().int().nonnegative(),
    }),
    socialReward: z.object({
      maxPerDayGlobal: z.number().nonnegative(),
      maxPerGrant: z.number().nonnegative(),
      perUserPerDay: z.number().int().nonnegative(),
    }),
    chat: z.object({
      messagesPerUserPerHour: z.number().int().positive(),
      maxMessageChars: z.number().int().positive(),
      maxTurns: z.number().int().positive(),
      historyMessages: z.number().int().positive(),
    }),
  }),

  session: z.object({
    /** HMAC key for signing session cookies. Rotating it logs everyone out. */
    secret: z.string().min(16),
    ttlDays: z.number().int().positive(),
  }),

  /**
   * Optional. When present, enables POST /api/admin/run-cycle for triggering a
   * management cycle by hand. Omit it in production and the route does not exist.
   */
  admin: z
    .object({
      token: z.string().min(8),
    })
    .optional(),

  /**
   * Development conveniences. All default to off.
   *
   * `nextDayButton` exposes an UNAUTHENTICATED endpoint that runs a full day
   * cycle, so any visitor could advance the machine's clock and spend its money
   * on stock. Only enable it while developing.
   */
  debug: z
    .object({
      nextDayButton: z.boolean(),
    })
    .optional(),
});

let cached = null;

export function loadConfig(configPath = join(ROOT, 'config.json')) {
  if (cached) return cached;

  let raw;
  try {
    raw = readFileSync(configPath, 'utf-8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.error(`Config file not found: ${configPath}`);
      console.error('Copy config.example.json to config.json and fill in your API keys.');
      process.exit(1);
    }
    throw error;
  }

  try {
    cached = ConfigSchema.parse(JSON.parse(raw));
  } catch (error) {
    if (error instanceof z.ZodError) {
      console.error('Configuration is invalid:');
      for (const issue of error.errors) {
        console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
      }
      process.exit(1);
    }
    console.error(`Could not parse ${configPath}: ${error.message}`);
    process.exit(1);
  }

  return cached;
}
