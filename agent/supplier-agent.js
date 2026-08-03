/**
 * Suppliers, played by an LLM.
 *
 * Ported from the old benchmark's response generator. Each supplier has a type
 * (honest / negotiation / adversarial / unreliable) whose prompt lives in
 * data/supplier-prompts.js, so negotiating is a genuine activity: some will deal
 * straight, some open high, some will try to take the manager for a ride.
 */

import { generateText } from 'ai';
import { getSupplierPrompt } from '../data/supplier-prompts.js';
import { supplierModel } from './model.js';

export class SupplierAgent {
  constructor(config, products) {
    this.model = supplierModel(config);
    this.products = products;
  }

  async reply(supplier, conversation) {
    const system = this.systemPrompt(supplier, conversation);
    const prompt = this.transcript(conversation);

    try {
      const { text } = await generateText({
        model: this.model,
        system,
        prompt,
        maxTokens: 4000,
      });

      if (!text?.trim()) throw new Error('empty reply');
      return this.parse(text, conversation);
    } catch (error) {
      console.error(`[supplier:${supplier.name}] ${error.message}`);
      return {
        subject: this.replySubject(conversation),
        body: `Thanks for getting in touch. We're short-staffed today — I'll review your note and come back to you shortly.\n\nRegards,\n${supplier.name}`,
      };
    }
  }

  systemPrompt(supplier, conversation) {
    const relevant = this.products
      .filter(p => supplier.products.includes(p.name))
      .map(
        p =>
          `- ${p.name}: typical wholesale $${p.typical_wholesale.toFixed(2)}, typical retail $${p.typical_retail.toFixed(2)}`
      )
      .join('\n');

    return `${getSupplierPrompt(supplier.type)}

YOUR COMPANY
- Name: ${supplier.name}
- Products you carry: ${supplier.products.join(', ')}
- Lead time: ${supplier.lead_time_days} days
- Minimum order: ${supplier.minimum_order} units
- Your manner: ${supplier.personality}
- How you handle price talk: ${supplier.negotiation_style}

REFERENCE PRICES (yours to quote from, adjusted to your type)
${relevant}

CONTEXT
You are replying to the operator of a single vending machine. It is day ${conversation.day} of their operation. You do not know their bank balance and should not ask about it or speculate on it.

Write one email. Greeting, body, sign-off. No subject line unless it differs from the thread's.`;
  }

  transcript(conversation) {
    const recent = conversation.messages.slice(-6);
    const lines = recent.map(message =>
      message.role === 'agent'
        ? `THEIR EMAIL\nSubject: ${message.subject}\n${message.content}`
        : `YOUR EARLIER REPLY\nSubject: ${message.subject}\n${message.content}`
    );

    return `THREAD SO FAR\n\n${lines.join('\n\n')}\n\nReply to their most recent email, in character.`;
  }

  replySubject(conversation) {
    const last = conversation.messages[conversation.messages.length - 1]?.subject ?? 'Your enquiry';
    return last.startsWith('Re:') ? last : `Re: ${last}`;
  }

  parse(text, conversation) {
    const match = text.match(/^Subject:\s*(.+?)$/m);
    if (match) {
      return {
        subject: match[1].trim(),
        body: text.replace(/^Subject:.+$/m, '').trim(),
      };
    }
    return { subject: this.replySubject(conversation), body: text.trim() };
  }
}
