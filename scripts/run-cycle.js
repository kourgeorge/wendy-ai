#!/usr/bin/env node
/**
 * Trigger a management cycle by hand, instead of waiting for the scheduled hour.
 *
 * This deliberately goes through the running server's admin endpoint rather than
 * running a cycle in this process. The store lock lives in memory, so a second
 * process writing the same files would not be serialized against the server's
 * purchases and chats — it would race them.
 *
 * Usage:
 *   npm run cycle           # run today's cycle if it hasn't run yet
 *   npm run cycle -- force  # run one even if today's already happened
 */

import { loadConfig } from '../server/config.js';

const config = loadConfig();

if (!config.admin?.token) {
  console.error('No admin.token in config.json — add one to enable manual cycles.');
  process.exit(1);
}

const force = process.argv.includes('force');
const port = process.env.PORT ?? 3002;
const url = `http://localhost:${port}/api/admin/run-cycle`;

console.log(`Triggering a${force ? ' forced' : ''} cycle via ${url} …`);
console.log('(the agent takes a minute or so)');

let response;
try {
  response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-admin-token': config.admin.token,
    },
    body: JSON.stringify({ force }),
  });
} catch (error) {
  console.error(`Could not reach the server on port ${port}: ${error.message}`);
  console.error('Start it first with `npm start`.');
  process.exit(1);
}

const body = await response.json().catch(() => null);

if (!response.ok) {
  console.error(`Failed (${response.status}): ${body?.error ?? 'unknown error'}`);
  process.exit(1);
}

if (body?.skipped) {
  console.log(`Skipped: ${body.skipped}`);
  console.log('Use `npm run cycle -- force` to run one anyway.');
  process.exit(0);
}

console.log(`\nDay ${body.day} complete.\n`);
if (body.manager?.summary) console.log(body.manager.summary);
if (body.summary) {
  const s = body.summary;
  console.log(
    `\nBalance $${s.balance.toFixed(2)} · net worth $${s.net_worth.toFixed(2)} · ` +
      `${s.units_in_machine} units in the machine, ${s.units_in_storage} in storage`
  );
}
