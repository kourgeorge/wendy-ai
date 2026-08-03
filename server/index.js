#!/usr/bin/env node
/**
 * The vending machine server.
 *
 * Serves the storefront, the purchase and chat APIs, and owns the machine's clock.
 * One process: the scheduler runs in-process so it shares the store lock with HTTP
 * requests, which is what keeps a daily cycle from colliding with a purchase.
 */

import express from 'express';
import { existsSync } from 'fs';
import { join } from 'path';

import { loadConfig } from './config.js';
import { WEB_DIST, MACHINE_FILE } from './paths.js';
import { ensureStore, loadProducts, loadSuppliers } from './schema.js';
import { reconcileMachineShape } from './machine-ops.js';
import { mutate } from './store.js';
import { sessionMiddleware } from './auth.js';
import { authRoutes } from './routes/auth.js';
import { machineRoutes } from './routes/machine.js';
import { feedRoutes } from './routes/feed.js';
import { chatRoutes } from './routes/chat.js';
import { adminRoutes } from './routes/admin.js';
import { debugRoutes } from './routes/debug.js';
import { broadcastRoutes } from './routes/broadcasts.js';
import { startScheduler } from './sim/daily-cycle.js';

const config = loadConfig();

// Fail fast on unreadable data files rather than at the first agent cycle.
const products = loadProducts();
const suppliers = loadSuppliers();

const seeded = ensureStore(config);
if (seeded) {
  console.log(
    `[store] new machine created with $${config.machine.startingBalance.toFixed(2)} — ` +
      'it will stock itself on the first cycle'
  );
}

// The grid shape is stored per machine, so a config change needs applying to the
// live machine rather than silently disagreeing with it.
const reshaped = await mutate(MACHINE_FILE, machine =>
  machine ? reconcileMachineShape(machine, config) : null
);
if (reshaped) {
  console.log(
    `[store] grid reshaped ${reshaped.from} -> ${reshaped.to}; ` +
      `${reshaped.units_returned_to_storage} units returned to the storeroom`
  );
}

const app = express();

// Behind a reverse proxy, trust X-Forwarded-For so rate limits key on the real client.
app.set('trust proxy', true);
app.use(express.json({ limit: '32kb' }));
app.use(sessionMiddleware(config));

app.use('/api', authRoutes(config));
app.use('/api', machineRoutes(config));
app.use('/api', feedRoutes());
app.use('/api', chatRoutes(config));
app.use('/api', broadcastRoutes());

if (config.admin?.token) {
  app.use('/api/admin', adminRoutes(config));
  console.log('[admin] manual cycle endpoint enabled');
}

if (config.debug?.nextDayButton) {
  app.use('/api/debug', debugRoutes(config));
  console.warn(
    '[debug] next-day button ENABLED — /api/debug/next-day is unauthenticated. ' +
      'Do not run like this in production.'
  );
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, products: products.length, suppliers: suppliers.length });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'No such endpoint.' }));

// Serve the built storefront, if it has been built.
if (existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST));
  app.get('*', (_req, res) => res.sendFile(join(WEB_DIST, 'index.html')));
} else {
  console.log('[web] web/dist not found — run `npm run build` to serve the storefront');
}

// eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity
app.use((error, _req, res, _next) => {
  console.error(`[http] ${error.stack ?? error.message}`);
  res.status(500).json({ error: 'Something went wrong.' });
});

const port = Number(process.env.PORT) || 3002;
const server = app.listen(port, () => {
  console.log(`[http] listening on http://0.0.0.0:${port}`);
  startScheduler(config).catch(error =>
    console.error(`[cycle] scheduler failed to start: ${error.message}`)
  );
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`\n[http] ${signal} — shutting down`);
    server.close(() => process.exit(0));
    // Don't let a hung connection hold the process open forever.
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
