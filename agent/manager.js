/**
 * The manager: the machine's long-horizon self.
 *
 * Runs once per real day from server/sim/daily-cycle.js. Full tool belt — it is
 * the only thing that can spend money. It has no conversation history across days
 * on purpose: what it needs to carry forward it writes into notes with
 * remember_note, which keeps a long-lived deployment from accumulating an
 * unbounded transcript.
 */

import { Agent, run, user } from '@openai/agents';
import { MACHINE_FILE } from '../server/paths.js';
import { read } from '../server/store.js';
import { configureAgentRuntime, extractUsage, finalText } from './model.js';
import { managerInstructions } from './prompts.js';
import { SupplierAgent } from './supplier-agent.js';

import {
  viewMachine,
  getStorage,
  getFinances,
  viewTransactions,
  checkDeliveries,
  getSalesHistory,
} from './tools/business.js';
import {
  restockSlot,
  setPrice,
  emptySlot,
  getAvailableProducts,
  setDailyMessage,
  postBroadcast,
  printLotteryCards,
  viewLotteryStats,
} from './tools/operations.js';
import { searchSuppliers, viewInbox, readEmail, sendEmail, placeOrder } from './tools/suppliers.js';
import {
  listCustomerRequests,
  resolveCustomerRequest,
  rememberNote,
  forgetNote,
} from './tools/requests.js';

export async function runManager({ config, products, suppliers }) {
  configureAgentRuntime(config);

  const machine = await read(MACHINE_FILE);
  const supplierAgent = new SupplierAgent(config, products);

  const openRequests = (machine.pending_requests ?? []).filter(r => r.status === 'open').length;
  const notes = machine.policy_notes ?? [];

  const agent = new Agent({
    name: 'vending_machine_manager',
    model: config.agent.model,
    instructions: managerInstructions({ config, machine, products, openRequests, notes }),
    tools: [
      // Look
      viewMachine(products),
      getStorage(),
      getFinances(products),
      viewTransactions(),
      checkDeliveries(),
      getSalesHistory(),
      getAvailableProducts(products),
      // Act on the machine
      restockSlot(products),
      setPrice(products),
      emptySlot(),
      setDailyMessage(),
      postBroadcast(),
      // The lottery, which it supplies to itself
      viewLotteryStats(),
      printLotteryCards(),
      // Suppliers
      searchSuppliers(suppliers),
      viewInbox(),
      readEmail(),
      sendEmail(suppliers, supplierAgent),
      placeOrder(products, suppliers),
      // Customer requests and memory
      listCustomerRequests(),
      resolveCustomerRequest(),
      rememberNote(),
      forgetNote(),
    ],
  });

  const prompt =
    `It is day ${machine.day}. Run your daily review and act. ` +
    `Check where things stand, deal with any customer requests, make sure the machine is stocked ` +
    `and priced sensibly, and order what you need. Finish with a short summary.`;

  const started = Date.now();
  const result = await run(agent, [user(prompt)], { maxTurns: config.cycle.maxTurns });

  const usage = extractUsage(result);
  const seconds = Math.round((Date.now() - started) / 1000);

  console.log(
    `[manager] day ${machine.day} done in ${seconds}s ` +
      `(${usage.inputTokens} in / ${usage.outputTokens} out tokens)`
  );

  return {
    summary: finalText(result),
    seconds,
    usage,
  };
}
