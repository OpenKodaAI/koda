import { anthropic } from '@ai-sdk/anthropic';
import type { ModelMessage } from 'ai';
import * as z from 'zod';
import { bareHost, classifyAddress } from '@koda/contracts/security/ip';
import { KodaError } from '../kernel';
import { checkShape } from './guarded/address';
import { CONSUMERS } from './guarded/consumers';
import type { ModelTarget } from './ports';
import type { StepStreamDeps, StepStreamInput } from './stream-step';

export interface SearchRequest {
  runId: string;
  sessionId: string;
  agentId: string;
  stepId: string;
  modelId: string;
  signal: AbortSignal;
}
export interface SearchReceipt extends SearchRequest {
  callId: string;
  query: string;
  results: readonly { url: string; title?: string; pageAge?: string }[];
}
export interface ConnectedOffer {
  schema: Record<string, unknown>;
  bind(callId: string): void;
}
export interface NativeSearch {
  connected?(input: SearchRequest): ConnectedOffer | undefined;
  remaining(input: SearchRequest): number;
  enabled(input: SearchRequest): boolean;
  completed(receipt: SearchReceipt): Promise<void>;
  connectedOrigin?(stepId: string): boolean;
  allowHistory(input: SearchRequest, stepId: string): boolean;
}

const usage = z.object({
  server_tool_use: z.object({
    web_search_requests: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }),
});
const frame = z.object({
  type: z.string(),
  usage: z.unknown().optional(),
  message: z.object({ usage: z.unknown().optional() }).optional(),
  content_block: z
    .object({
      type: z.string(),
      name: z.string().optional(),
      id: z.string().optional(),
      tool_use_id: z.string().optional(),
    })
    .optional(),
});
const citation = z.object({
  type: z.literal('content_block_delta'),
  delta: z.object({
    type: z.literal('citations_delta'),
    citation: z.object({
      type: z.literal('web_search_result_location'),
      url: z.string().max(2048),
    }),
  }),
});
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const call = z.strictObject({
  query: z
    .string()
    .min(1)
    .max(500)
    .refine((v) => v.trim().length > 0),
});
const rawResults = z
  .array(
    z.object({
      type: z.literal('web_search_result'),
      url: z.string().min(1).max(2048),
      title: z.string().max(4096).nullish(),
      pageAge: z.string().max(256).nullish(),
      encryptedContent: z.string().min(1),
    }),
  )
  .max(20);
function reject(): never {
  throw new KodaError('provider.bad_response');
}

export function publicSearchUrl(value: string) {
  try {
    const url = new URL(value);
    checkShape(url, CONSUMERS['web-fetch']);
    const host = bareHost(url.hostname).replace(/\.$/, '');
    const address = classifyAddress(host);
    if ((address && address !== 'global') || host === 'localhost' || host.endsWith('.localhost'))
      return reject();
    url.hash = '';
    return url.href;
  } catch {
    return reject();
  }
}

function parseResults(output: unknown) {
  const parsed = rawResults.safeParse(output);
  if (!parsed.success) return reject();
  // Only the documented public projection can leave the adapter. Encrypted provider handles
  // are scoped to wire-level continuation, which Koda deliberately does not request.
  return parsed.data.map(({ url, title, pageAge }) => ({
    url: publicSearchUrl(url),
    ...(title ? { title } : {}),
    ...(pageAge ? { pageAge } : {}),
  }));
}

function request(target: ModelTarget, input: StepStreamInput): SearchRequest | undefined {
  const { runId, sessionId, agentId, stepId } = input.attribution ?? {};
  if (!runId || !sessionId || !agentId || !stepId) return;
  if (
    input.purpose !== 'chat' ||
    !target.profile.tools ||
    target.profile.runtime !== 'native' ||
    target.profile.kind !== 'chat'
  )
    return;
  return { runId, sessionId, agentId, stepId, modelId: input.modelId, signal: input.signal };
}

interface Site {
  request: SearchRequest;
  port: NativeSearch;
}
interface Pending {
  query?: string;
  sawOutput?: boolean;
  delivered?: string;
}

function declaration(site: Site | undefined, input: StepStreamInput) {
  if (
    !site ||
    !input.tools.some((t) => t.name === 'web_search') ||
    !site.port.enabled(site.request)
  )
    return;
  const limit = site.port.remaining(site.request);
  if (limit < 1) return;
  return { tool: anthropic.tools.webSearch_20250305({ maxUses: limit }), limit };
}

// Generic tool-call history cannot be replayed as a provider-native action. Keep only
// verified, already enveloped evidence for the same model and omit the private query.
function project(messages: readonly ModelMessage[], native: boolean, site?: Site) {
  const out: ModelMessage[] = [];
  const searchSteps = new Set<string>();
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      const content = m.content.filter((p) => {
        if (p.type !== 'tool-call' || p.toolName !== 'web_search') return true;
        searchSteps.add(p.toolCallId);
        return false;
      });
      if (content.length) out.push({ ...m, content });
    } else if (m.role === 'tool') {
      const text: string[] = [];
      const content = m.content.filter((p) => {
        if (p.type !== 'tool-result' || p.toolName !== 'web_search') return true;
        if (
          p.output.type === 'text' &&
          p.output.value.startsWith('<untrusted_content ') &&
          p.output.value.slice(0, 256).includes('source="web_search"') &&
          searchSteps.delete(p.toolCallId) &&
          (native || site?.port.connectedOrigin?.(p.toolCallId)) &&
          site?.port.allowHistory(site.request, p.toolCallId)
        )
          text.push(p.output.value);
        return false;
      });
      if (content.length) out.push({ ...m, content });
      if (text.length) out.push({ role: 'user', content: text.join('\n') });
    } else out.push(m);
  }
  return out;
}

export function searchExchange(deps: StepStreamDeps, input: StepStreamInput, target: ModelTarget) {
  const ctx = request(target, input);
  const site = ctx && deps.search ? { request: ctx, port: deps.search() } : undefined;
  const native =
    target.connection.brand === 'anthropic' &&
    target.connection.kind === 'catalog' &&
    target.connection.baseUrl === null &&
    target.profile.webSearch;
  const offered = declaration(native ? site : undefined, input);
  const connected =
    !offered && site && input.tools.some((t) => t.name === 'web_search')
      ? site.port.connected?.(site.request)
      : undefined;
  const pending = new Map<string, Pending>();
  const sources = new Map<string, number>();
  let requests: number | undefined;
  function observeFrame(rawValue: unknown) {
    const item = frame.safeParse(rawValue).data;
    if (!item) return;
    if (item.type === 'message_start' || item.type === 'message_delta') {
      const counts = usage.safeParse(item.message?.usage ?? item.usage).data;
      if (counts) requests = Math.max(requests ?? 0, counts.server_tool_use.web_search_requests);
    }
    if (item.type !== 'content_block_start' || !item.content_block) return;
    const block = item.content_block;
    if (block.type === 'server_tool_use') {
      const key = id.safeParse(block.id).data;
      if (
        !site ||
        !offered ||
        !key ||
        block.name !== 'web_search' ||
        pending.has(key) ||
        pending.size >= offered.limit
      )
        reject();
      pending.set(key, {});
    } else if (block.type === 'web_search_tool_result') {
      const state = block.tool_use_id ? pending.get(block.tool_use_id) : undefined;
      if (!state?.query) reject();
      state.sawOutput = true;
    }
  }
  function raw(value: unknown) {
    observeFrame(value);
    const cited = citation.safeParse(value).data;
    if (!cited) return;
    const url = publicSearchUrl(cited.delta.citation.url);
    const n = sources.get(url);
    if (n && deps.redactor.redact(url).text === url) return '[' + n + '](<' + url + '>)';
    return;
  }
  function called(part: {
    toolName: string;
    toolCallId: string;
    providerExecuted?: boolean | undefined;
    input: unknown;
  }) {
    if (!part.providerExecuted) {
      if (part.toolName !== 'web_search') return false;
      if (!connected) return reject();
      connected.bind(part.toolCallId);
      return false;
    }
    const state = pending.get(part.toolCallId);
    const query = call.safeParse(part.input).data?.query;
    if (!state || state.query || !part.providerExecuted || part.toolName !== 'web_search' || !query)
      reject();
    state.query = query;
    return true;
  }
  async function complete(part: { toolName: string; toolCallId: string; output: unknown }) {
    const state = pending.get(part.toolCallId);
    if (!site || !state?.query || !state.sawOutput || part.toolName !== 'web_search') reject();
    const results = parseResults(part.output);
    const signature = JSON.stringify(results);
    if (state.delivered === signature) return;
    if (state.delivered !== undefined) reject();
    await site.port.completed({
      ...site.request,
      callId: part.toolCallId,
      query: state.query,
      results,
    });
    if (ctx?.signal.aborted) throw new KodaError('rpc.cancelled');
    state.delivered = signature;
    for (const { url } of results) if (!sources.has(url)) sources.set(url, sources.size + 1);
  }
  function assertSettled() {
    for (const item of pending.values()) if (item.delivered === undefined) reject();
  }
  return {
    connected: connected?.schema,
    offered: offered?.tool,
    messages: project(input.messages, native, site),
    called,
    raw,
    complete,
    assertSettled,
    fees: () => (requests === undefined ? undefined : { web_search: requests }),
  };
}
