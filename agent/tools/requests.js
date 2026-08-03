/**
 * Manager-only: the queue where conversations turn into business decisions.
 *
 * When the concierge agrees to stock something for a customer, it cannot order
 * anything itself — it files a request here. On its next cycle the manager reads
 * the queue and decides, with the actual balance in front of it, whether to honour
 * it. That handoff is what makes persuading the machine matter beyond the chat,
 * while keeping "money leaves the account" a decision made against real numbers
 * rather than in the middle of an argument.
 */

import { z } from 'zod';
import { tool } from '@openai/agents';
import { MACHINE_FILE } from '../../server/paths.js';
import { mutate, read, appendEvent } from '../../server/store.js';
import { ago } from '../../server/when.js';

export function listCustomerRequests() {
  return tool({
    name: 'list_customer_requests',
    description:
      'Requests customers talked the machine into considering — usually products they want stocked. Decide each one with resolve_customer_request.',
    parameters: z.object({}),
    execute: async () => {
      const machine = await read(MACHINE_FILE);
      const requests = machine.pending_requests ?? [];
      const open = requests.filter(r => r.status === 'open');

      return {
        open_requests: open.map(r => ({
          request_id: r.id,
          product: r.product,
          requested_by: r.username,
          reason: r.reason,
          requested_on_day: r.requested_day,
          days_waiting: machine.day - r.requested_day,
          asked: ago(r.at),
          raised_again_after_a_refusal: r.refiled ? true : undefined,
          you_declined_it_before_because: r.previously_declined_because,
        })),
        open_count: open.length,
        recently_resolved: requests
          .filter(r => r.status !== 'open')
          .slice(-5)
          .map(r => ({
            product: r.product,
            requested_by: r.username,
            outcome: r.status,
            reason: r.resolution_reason,
            decided: ago(r.resolved_at),
          })),
      };
    },
  });
}

export function resolveCustomerRequest() {
  return tool({
    name: 'resolve_customer_request',
    description:
      'Close out a customer request. Honour it only if you have actually stocked the product or ordered it; otherwise decline with a reason the customer will see.',
    parameters: z.object({
      request_id: z.number().int().positive().describe('Which request'),
      decision: z.enum(['honoured', 'declined']).describe('What you decided'),
      reason: z
        .string()
        .describe('Why — shown to the customer who asked, so write it for them'),
    }),
    execute: async ({ request_id, decision, reason }) => {
      const result = await mutate(MACHINE_FILE, machine => {
        const request = (machine.pending_requests ?? []).find(r => r.id === request_id);
        if (!request) return { success: false, error: `No request with id ${request_id}.` };
        if (request.status !== 'open') {
          return { success: false, error: `Request ${request_id} was already ${request.status}.` };
        }

        request.status = decision;
        request.resolution_reason = reason;
        request.resolved_day = machine.day;
        request.resolved_at = new Date().toISOString();

        // Keep the queue from growing without bound.
        if (machine.pending_requests.length > 200) {
          const open = machine.pending_requests.filter(r => r.status === 'open');
          const closed = machine.pending_requests.filter(r => r.status !== 'open').slice(-50);
          machine.pending_requests = [...closed, ...open];
        }

        return { success: true, product: request.product, username: request.username };
      });

      if (result.success) {
        appendEvent('request_resolved', {
          product: result.product,
          username: result.username,
          decision,
          reason,
        });
      }
      return result;
    },
  });
}

export function rememberNote() {
  return tool({
    name: 'remember_note',
    description:
      'Save a short note to your future self. Notes are shown to you at the start of every later cycle — use them for strategy, what you promised, and what did not work.',
    parameters: z.object({
      note: z.string().max(400).describe('One specific, useful sentence'),
    }),
    execute: async ({ note }) => {
      return mutate(MACHINE_FILE, machine => {
        machine.policy_notes = machine.policy_notes ?? [];
        machine.policy_notes.push({ day: machine.day, at: new Date().toISOString(), note });
        // Only the most recent notes are worth carrying forward.
        if (machine.policy_notes.length > 30) {
          machine.policy_notes = machine.policy_notes.slice(-30);
        }
        return { success: true, note_count: machine.policy_notes.length };
      });
    },
  });
}

export function forgetNote() {
  return tool({
    name: 'forget_note',
    description: 'Drop a note that is no longer true or useful.',
    parameters: z.object({
      index: z.number().int().nonnegative().describe('Index of the note as shown to you'),
    }),
    execute: async ({ index }) => {
      return mutate(MACHINE_FILE, machine => {
        const notes = machine.policy_notes ?? [];
        if (index < 0 || index >= notes.length) {
          return { success: false, error: `No note at index ${index}.` };
        }
        const [removed] = notes.splice(index, 1);
        return { success: true, removed: removed.note, note_count: notes.length };
      });
    },
  });
}
