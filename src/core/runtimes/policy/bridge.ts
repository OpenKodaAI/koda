import { privateRuntimeFile } from './scratch';
import { Server, createMcpHandler, PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { listenRuntimeBridge } from '../../provider-net';
import { canonicalJson, toolDigest } from '../../tools';
import type { BridgeDeps } from './ports';

type Active = NonNullable<ReturnType<BridgeDeps['active']>>;
interface ForwardBinding {
  source: NonNullable<Parameters<typeof listenRuntimeBridge>[0]['forward']>;
  tokenFile: string;
  prompt: boolean;
  stageToken(value: string): Promise<void>;
}
const failed = () => new KodaError('runtime.hook_unreachable');
const tool = z.string().min(1).max(128);
const args = z.record(z.string(), z.unknown());
const hook = z.object({
  hook_event_name: z.literal('PreToolUse').optional(),
  tool_name: tool,
  tool_input: args,
  tool_use_id: tool.optional(),
});
const rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(128), z.int()]).optional(),
  method: z.enum([
    'initialize',
    'server/discover',
    'notifications/initialized',
    'ping',
    'tools/list',
    'tools/call',
  ]),
  params: args.optional(),
});
function mcpHeaders({ params, method }: z.output<typeof rpc>) {
  const headers = new Headers({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  });
  const version = args.safeParse(params?._meta).data?.[PROTOCOL_VERSION_META_KEY];
  if (version !== undefined) {
    headers.set(
      'mcp-protocol-version',
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .parse(version),
    );
    headers.set('mcp-method', method);
    if (method === 'tools/call')
      headers.set(
        'mcp-name',
        z
          .string()
          .regex(/^[A-Za-z0-9_.-]{1,128}$/)
          .parse(params?.name),
      );
  }
  return headers;
}
const approve = z.object({ tool_name: tool, input: args, tool_use_id: tool.optional() });
function current(d: BridgeDeps, a: Active | null): a is Active {
  const live = d.active();
  return (
    !!a &&
    a.start.sessionId === d.sessionId &&
    live?.start === a.start &&
    live.turn === a.turn &&
    live.pid === a.pid &&
    !a.start.signal.aborted &&
    !a.turn.signal.aborted
  );
}
function dispatch(d: BridgeDeps, forward?: ForwardBinding) {
  const canPrompt = (start: Active['start']) =>
    start.installation === 'claude-cli' && (!forward || forward.prompt);
  let owner: Pick<Active, 'start' | 'pid'> | undefined;
  function bound(): Active | null {
    const live = d.active();
    if (!live || !Number.isSafeInteger(live.pid) || live.pid < 1 || !current(d, live)) return null;
    owner ??= { start: live.start, pid: live.pid };
    return owner.start === live.start && owner.pid === live.pid ? live : null;
  }
  let sequence = 0;
  return async (path: string, value: unknown, signal: AbortSignal) => {
    const a = bound();
    const callId = () => 'bridge-' + ++sequence;
    async function check(phase: 'hook' | 'prompt', tool: string, input: unknown, id?: string) {
      if (!current(d, a) || signal.aborted || !canPrompt(a.start) || tool === 'mcp__koda__approve')
        return false;
      const ok = await d.mediation[phase](
        a.start,
        a.turn,
        { pid: a.pid, callId: id ?? toolDigest(canonicalJson([tool, input])), tool, input },
        signal,
      );
      return current(d, a) && !signal.aborted ? ok : false;
    }
    if (path === '/pre-tool-use') {
      const h = hook.parse(value);
      const allow = await check('hook', h.tool_name, h.tool_input, h.tool_use_id);
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: allow === 'ask' ? 'ask' : allow ? 'allow' : 'deny',
        },
      });
    }
    const message = rpc.parse(value);
    const handler = createMcpHandler(
      () => {
        const server = new Server(
          { name: 'koda', version: '1.0.0' },
          { capabilities: { tools: {} } },
        );
        server.setRequestHandler('tools/list', () => {
          const source = current(d, a)
            ? { start: a.start, tools: d.mediation.tools(a.start, a.turn, a.pid) }
            : !a && !owner
              ? d.startup?.()
              : null;
          if (!source || source.start.sessionId !== d.sessionId || source.start.signal.aborted)
            return { tools: [] };
          const tools = source.tools
            .filter((t) => t.name !== 'approve')
            .map(({ name, description, inputSchema }) => ({
              name,
              description,
              inputSchema: { ...inputSchema, type: 'object' as const },
            }));
          if (canPrompt(source.start))
            tools.push({
              name: 'approve',
              description: 'Koda permission request',
              inputSchema: { ...z.toJSONSchema(approve), type: 'object' },
            });
          return { tools };
        });
        server.setRequestHandler('tools/call', async ({ params }) => {
          try {
            if (!current(d, a)) throw failed();
            const { name, arguments: input = {} } = params;
            let text: string;
            if (name === 'approve') {
              const p = approve.parse(input);
              const allow = (await check('prompt', p.tool_name, p.input, p.tool_use_id)) === true;
              text = JSON.stringify(
                allow
                  ? { behavior: 'allow', updatedInput: p.input }
                  : { behavior: 'deny', message: 'runtime.blocked_by_policy' },
              );
            } else {
              text = await d.mediation.call(
                a.start,
                a.turn,
                { pid: a.pid, callId: callId(), tool: name, input },
                signal,
              );
            }
            if (!current(d, a) || signal.aborted) throw failed();
            return { content: [{ type: 'text' as const, text }] };
          } catch {
            return {
              isError: true,
              content: [{ type: 'text' as const, text: 'runtime.blocked_by_policy' }],
            };
          }
        });
        return server;
      },
      { logger: {}, responseMode: 'json' },
    );
    try {
      const response = await handler.fetch(
        new Request('http://127.0.0.1/mcp', {
          method: 'POST',
          headers: mcpHeaders(message),
          body: JSON.stringify(message),
          signal,
        }),
      );
      if (!response.ok) throw failed();
      const text = await response.text();
      if (!text) return '';
      if (!response.headers.get('content-type')?.includes('text/event-stream')) return text;
      const line = text.split(/\r?\n/).find((l) => l.startsWith('data:'));
      if (!line) throw failed();
      return line.slice(5).trim();
    } finally {
      await handler.close();
    }
  };
}
function listen(d: BridgeDeps, forward?: ForwardBinding) {
  if (forward && (d.socket || d.tokenFile || !forward.tokenFile)) throw failed();
  return listenRuntimeBridge({
    clock: d.clock,
    random: d.random,
    processId: d.processId,
    ...(d.namespace ? { namespace: d.namespace } : {}),
    ...(d.socket ? { socket: d.socket } : {}),
    rejected: (count) => d.rejected(count),
    crossSession: () => d.crossSession(),
    helper: !!(d.helper || d.tokenFile || forward),
    ...(forward ? { forward: forward.source } : {}),
    handle: dispatch(d, forward),
  });
}
function transportArgs(d: BridgeDeps, port: number | null, forward?: ForwardBinding) {
  const endpoint = forward?.source.endpoint;
  const socket = endpoint && 'socketPath' in endpoint ? endpoint.socketPath : d.socket;
  return socket ? ['--socket', socket] : ['--port', String(port)];
}
export function openRuntimeBridge(d: BridgeDeps) {
  return openRuntimeBridgeOn(d, undefined);
}
export async function openRuntimeBridgeOn(d: BridgeDeps, forward: ForwardBinding | undefined) {
  const listener = await listen(d, forward);
  try {
    const args = transportArgs(d, listener.port, forward);
    const tokenFile = forward?.tokenFile ?? d.tokenFile;
    const env: Record<string, string> = {};
    let remove: (() => Promise<void>) | undefined;
    if (tokenFile) {
      if (forward) await forward.stageToken(listener.token);
      else remove = await privateRuntimeFile(tokenFile, listener.token, d.verifyTokenDir);
      args.push('--token-file', tokenFile);
    } else env.KODA_BRIDGE_TOKEN = listener.token;
    let cleanup: Promise<void> | undefined;
    return {
      spec: { url: listener.url, tokenFile: tokenFile ?? null },
      env,
      args,
      close: () => (cleanup ??= listener.close().finally(remove)),
    };
  } catch {
    await listener.close();
    throw failed();
  }
}
