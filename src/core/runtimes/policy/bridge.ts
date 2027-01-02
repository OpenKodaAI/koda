import { privateRuntimeFile } from './scratch';
import { Server, createMcpHandler } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { KodaError, isKodaError } from '../../kernel';
import { listenRuntimeBridge } from '../../provider-net';
import { canonicalJson, toolDigest } from '../../tools';
import type { BridgeDeps } from './ports';
import { args, cliCallId, rpcHeaders, rpcSchema } from './rpc';

type Active = NonNullable<ReturnType<BridgeDeps['active']>>;
interface ForwardBinding {
  source: NonNullable<Parameters<typeof listenRuntimeBridge>[0]['forward']>;
  tokenFile: string;
  prompt: boolean;
  stageToken(value: string): Promise<void>;
}
const failed = () => new KodaError('runtime.hook_unreachable');
const tool = z.string().min(1).max(128);
const hook = z.object({
  hook_event_name: z.literal('PreToolUse').optional(),
  tool_name: tool,
  tool_input: args,
  tool_use_id: tool.optional(),
});
const approve = z.object({ tool_name: tool, input: args, tool_use_id: tool.optional() });
/** What the model of the CLI reads. A person or a rule of theirs decided it, and no fault. */
const REFUSED = 'Error guardrail.denied: the person, or a rule they set in Koda, said no.';
/**
 * The question tool of Claude Code. It is no permission: the prompt tool carries the question to
 * the person, and the answers go back in the input (R5856).
 */
const QUESTION = 'AskUserQuestion';
const UNANSWERED = 'The person gave no answer.';
const answersSchema = z.object({ answers: z.record(z.string(), z.string()) });
const said = (text: string, ok = true) => ({
  ...(ok ? {} : { isError: true }),
  content: [{ type: 'text' as const, text }],
});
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
      const allow =
        h.tool_name === QUESTION && current(d, a) && canPrompt(a.start)
          ? 'ask'
          : await check('hook', h.tool_name, h.tool_input, h.tool_use_id);
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: allow === 'ask' ? 'ask' : allow ? 'allow' : 'deny',
        },
      });
    }
    async function question({ start, turn, pid }: Active, p: z.output<typeof approve>) {
      const callId = p.tool_use_id ?? toolDigest(canonicalJson([p.tool_name, p.input]));
      const ask = { pid, callId, tool: QUESTION, input: p.input };
      try {
        const { answers } = answersSchema.parse(
          await d.mediation.clientTool(start, turn, ask, signal),
        );
        return { behavior: 'allow', updatedInput: { ...p.input, answers } };
      } catch {
        return { behavior: 'deny', message: UNANSWERED };
      }
    }
    const message = rpcSchema.parse(value);
    // A notice has no answer. A call that was given up ends with its connection (R5851).
    if (message.id === undefined) return '';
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
            if (name === 'approve') {
              const p = approve.parse(input);
              if (p.tool_name === QUESTION && canPrompt(a.start))
                return said(JSON.stringify(await question(a, p)));
              const allow = (await check('prompt', p.tool_name, p.input, p.tool_use_id)) === true;
              return said(
                JSON.stringify(
                  allow
                    ? { behavior: 'allow', updatedInput: p.input }
                    : { behavior: 'deny', message: REFUSED },
                ),
              );
            }
            const id = cliCallId(params) ?? 'bridge-' + ++sequence;
            const { text, ok } = await d.mediation.call(
              a.start,
              a.turn,
              { pid: a.pid, callId: id, tool: name, input },
              signal,
            );
            if (!current(d, a) || signal.aborted) throw failed();
            return said(text, ok);
          } catch (error) {
            return said(`Error ${isKodaError(error) ? error.code : 'tool.invalid_input'}`, false);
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
          headers: rpcHeaders(message),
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
