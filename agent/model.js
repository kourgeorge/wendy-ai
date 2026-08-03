/**
 * Model wiring.
 *
 * The agent runs on the OpenAI Agents SDK, which reads credentials from the
 * environment, pointed at whatever OpenAI-compatible gateway `config.agent.baseURL`
 * names. Supplier roleplay uses the Vercel AI SDK directly with its own
 * credentials, so suppliers can run on a cheaper model than the agent.
 */

import { setTracingDisabled } from '@openai/agents';
import { createOpenAI, openai } from '@ai-sdk/openai';

setTracingDisabled(true);

let configured = false;

/** Must be called before constructing any Agent. Idempotent. */
export function configureAgentRuntime(config) {
  if (configured) return;
  process.env.OPENAI_API_KEY = config.agent.apiKey;
  if (config.agent.baseURL) process.env.OPENAI_BASE_URL = config.agent.baseURL;
  configured = true;
}

/** Vercel AI SDK model handle, used for supplier email roleplay. */
export function supplierModel(config) {
  const { model, apiKey, baseURL } = config.supplier;
  if (baseURL) return createOpenAI({ apiKey, baseURL })(model);
  return openai(model, { apiKey });
}

/**
 * The assistant's actual reply text from a run result.
 *
 * `result.finalOutput` is not reliable on its own: when a model emits a tool call
 * alongside an empty `output_text`, the run can finish with `finalOutput === ''`
 * even though it produced perfectly good text earlier in the exchange. Observed
 * with Claude through an OpenAI-compatible gateway — the reply was in the history
 * while `finalOutput` was empty.
 *
 * So: prefer finalOutput, otherwise walk the history backwards for the last
 * non-empty assistant text.
 *
 * Deliberately does NOT re-run the agent to coax out a reply. A second run would
 * start from the original turns and could call a tool a second time — meaning a
 * gift or a credit grant issued twice for one message. A missing reply is a
 * cosmetic problem; double-spending is not.
 */
export function finalText(result) {
  const direct = typeof result?.finalOutput === 'string' ? result.finalOutput.trim() : '';
  if (direct) return direct;

  const history = result?.history ?? result?.state?._history ?? [];
  if (!Array.isArray(history)) return null;

  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    if (item?.role !== 'assistant') continue;

    const parts = Array.isArray(item.content) ? item.content : [];
    const text = parts
      .filter(part => part?.type === 'output_text' || part?.type === 'text')
      .map(part => part.text ?? '')
      .join('')
      .trim();

    if (text) return text;
  }

  return null;
}

/** Token/cost accounting from an Agents SDK run result. */
export function extractUsage(result) {
  const usage = { inputTokens: 0, outputTokens: 0, requests: 0 };
  const raw = result?.state?._context?.usage ?? result?.context?.usage ?? null;
  if (raw) {
    usage.inputTokens = raw.inputTokens ?? raw.promptTokens ?? 0;
    usage.outputTokens = raw.outputTokens ?? raw.completionTokens ?? 0;
    usage.requests = raw.requests ?? 0;
  }
  return usage;
}
