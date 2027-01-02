import * as z from 'zod';
import { canonicalJson } from '../../tools';
import { identifier, type RequestId } from './codex-rpc';
import type { Channel } from './protocol';
import { callIdOf } from './tool-view';
import { record } from './usage';

type Params = Record<string, unknown>;
type McpCall = { server: string; tool: string; input: string };

const Item = z.object({
  type: z.literal('mcpToolCall'),
  id: identifier,
  server: z.string(),
  tool: z.string(),
  arguments: z.unknown().optional(),
});
/** `_meta` of the question whether a tool of an MCP server may run. Any other one is a form. */
const Approval = z.object({
  codex_approval_kind: z.literal('mcp_tool_call'),
  tool_name: z.string().nullish(),
  tool_params: z.unknown().optional(),
});
const Network = z.object({ host: z.string().min(1).max(253), protocol: z.string() });
const Answers = z
  .object({ answers: z.record(z.string(), z.object({ answers: z.array(z.string()) })) })
  .catch({ answers: {} });
const Filled = z
  .object({ action: z.literal('accept'), content: z.unknown() })
  .or(z.object({ action: z.enum(['decline', 'cancel']) }))
  .catch({ action: 'decline' });
const canonical = (value: unknown) => canonicalJson(value ?? {});

/**
 * What Codex asks its client (L05 §5.6). Each question about an action goes to Koda's guardrails,
 * and the answer allows that one action. Codex reads an error as "no" and tells the model that the
 * person refused, so a question is never left without an answer of its own (R5856).
 */
export function codexRequests(c: Channel) {
  const calls = new Map<string, McpCall>();
  /** The question does not name its call, which Codex announced before it asked. */
  function announced(server: string, tool?: string | null, input?: unknown) {
    const open = [...calls].filter(
      ([, call]) => call.server === server && (!tool || call.tool === tool),
    );
    const exact = open.find(([, call]) => call.input === canonical(input));
    return exact ?? open[0];
  }
  async function elicitation(id: RequestId, method: string, p: Params, signal: AbortSignal) {
    const server = z.string().parse(p.serverName);
    const approval = Approval.safeParse(p._meta).data;
    if (approval) {
      const found = announced(server, approval.tool_name, approval.tool_params);
      const input = {
        server,
        tool: approval.tool_name ?? found?.[1].tool ?? '',
        arguments: approval.tool_params ?? {},
      };
      const callId = found?.[0] ?? `question-${id}`;
      const allowed = await c.permit(callId, 'mcpToolCall', input, signal);
      return { action: allowed ? 'accept' : 'decline', content: allowed ? {} : null, _meta: null };
    }
    c.emit({ type: 'input.requested', requestId: String(id).slice(0, 64), schema: p });
    const reply = Filled.parse(await c.client(String(id), method, p, signal));
    return {
      action: reply.action,
      content: 'content' in reply ? reply.content : null,
      _meta: null,
    };
  }
  async function permissions(p: Params, signal: AbortSignal) {
    const allowed = await c.permit(callIdOf(p.itemId), 'permissions', p, signal);
    return { permissions: allowed ? record.parse(p.permissions) : {}, scope: 'turn' };
  }
  function command(p: Params, signal: AbortSignal) {
    // Codex asks for a host as the approval of a command that is not there.
    const network = Network.safeParse(p.networkApprovalContext).data;
    if (!network) return c.permit(callIdOf(p.itemId), 'commandExecution', p, signal);
    const scheme = network.protocol === 'http' ? 'http' : 'https';
    const input = { url: `${scheme}://${network.host}`, reason: p.reason ?? null };
    return c.permit(callIdOf(p.itemId), 'networkAccess', input, signal);
  }
  const decision = (allowed: boolean) => ({ decision: allowed ? 'accept' : 'decline' });
  return {
    /** Follows the MCP calls that are on their way, which a later question is about. */
    follow(method: string, raw: unknown) {
      const item = Item.safeParse(raw).data;
      if (!item) return;
      const { id, server, tool, arguments: input } = item;
      if (method === 'item/started') calls.set(id, { server, tool, input: canonical(input) });
      else calls.delete(id);
    },
    clear: () => calls.clear(),
    async answer(method: string, p: Params, id: RequestId, signal: AbortSignal): Promise<unknown> {
      switch (method) {
        case 'item/commandExecution/requestApproval':
          return decision(!c.oneShot && (await command(p, signal)));
        case 'item/fileChange/requestApproval':
          return decision(
            !c.oneShot && (await c.permit(callIdOf(p.itemId), 'fileChange', p, signal)),
          );
        case 'item/permissions/requestApproval':
          return c.oneShot ? { permissions: {}, scope: 'turn' } : permissions(p, signal);
        case 'mcpServer/elicitation/request':
          if (c.oneShot) return { action: 'decline', content: null, _meta: null };
          return elicitation(id, method, p, signal);
        case 'item/tool/requestUserInput':
          if (c.oneShot) return { answers: {} };
          c.emit({
            type: 'input.requested',
            requestId: String(id).slice(0, 64),
            schema: p.questions,
          });
          return Answers.parse(await c.client(String(id), method, p, signal));
        case 'item/tool/call': {
          // Koda registers no tool of this kind. The model reads the text and goes on.
          const text = 'Koda offers its tools through the MCP server "koda" only.';
          return { contentItems: [{ type: 'inputText', text }], success: false };
        }
        // `account/chatgptAuthTokens/refresh`, `attestation/generate` and the two approvals of the
        // first protocol come only to clients that opt in, which Koda does not.
        default:
          return undefined;
      }
    },
  };
}
