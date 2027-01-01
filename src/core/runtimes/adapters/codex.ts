import * as z from 'zod';
import { KodaError } from '../../kernel';
import { thread } from './config';
import { decode, signedOut, usageLimit } from './events';
import { lines } from './lines';
import type { Channel, Protocol } from './protocol';
import { record } from './usage';

const identifier = z.string().min(1).max(128);
const rpcId = z.union([identifier, z.int()]);
const turnError = z.object({ codexErrorInfo: z.unknown().optional() }).nullish();
const completed = z.object({ id: identifier, status: z.string(), error: turnError });
const established = z.object({
  thread: z.object({ id: identifier }),
  approvalPolicy: z.string(),
  sandbox: z.object({ type: z.string() }),
});

function connection(
  c: Channel,
  notify: (method: string, p: Record<string, unknown>, id?: string | number) => Promise<unknown>,
) {
  let seq = 0;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(reason: unknown): void }
  >();
  const write = (msg: unknown) => c.proc.write(Buffer.from(JSON.stringify(msg) + '\n'));
  async function read() {
    try {
      for await (const line of lines(c.proc.output)) {
        const f = record.parse(JSON.parse(line));
        if (f.method !== undefined) {
          const id = rpcId.optional().parse(f.id);
          const reply = notify(z.string().parse(f.method), record.parse(f.params ?? {}), id);
          if (id === undefined) await reply;
          else
            void reply
              .then((result) =>
                write(
                  result === undefined
                    ? { id, error: { code: -32601, message: 'Unsupported' } }
                    : { id, result },
                ),
              )
              .catch(c.fail);
          continue;
        }
        const id = z.int().parse(f.id);
        const request = pending.get(id);
        if (!request) throw new KodaError('runtime.protocol_error');
        pending.delete(id);
        if (f.error) request.reject(new KodaError('runtime.protocol_error'));
        else request.resolve(f.result);
      }
    } finally {
      for (const p of pending.values()) p.reject(new KodaError('runtime.process_exited'));
      pending.clear();
    }
  }
  void read().catch(c.fail);
  return {
    write,
    request(method: string, params: unknown) {
      return new Promise<unknown>((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        write({ id, method, params });
      });
    },
  };
}

async function answer(c: Channel, method: string, id: string | number, p: Record<string, unknown>) {
  if (method === 'item/tool/requestUserInput' && !c.oneShot) {
    c.emit({ type: 'input.requested', requestId: String(id), schema: p.questions });
    const reply = await c.client(String(id), method, p);
    return z
      .object({ answers: z.record(z.string(), z.object({ answers: z.array(z.string()) })) })
      .catch({ answers: {} })
      .parse(reply);
  }
  if (
    method !== 'item/commandExecution/requestApproval' &&
    method !== 'item/fileChange/requestApproval'
  )
    return;
  const tool = method.split('/')[1] ?? 'unknown';
  const yes = !c.oneShot && (await c.permit(identifier.parse(p.itemId), tool, p));
  return { decision: yes ? 'accept' : 'decline' };
}
/** The codes of a failed turn that Koda acts on. Any other value stays a generic failure. */
function refusal(info: unknown) {
  if (info === 'usageLimitExceeded') return usageLimit();
  return info === 'unauthorized' ? signedOut() : undefined;
}
export async function codex(c: Channel): Promise<Protocol> {
  const args = thread(c.start, c.launch, c.oneShot);
  let current: string | null = null;
  let refused: ReturnType<typeof refusal>;
  let threadId: string | null = null;
  function noteTurnError(p: Record<string, unknown>) {
    if (!current || p.turnId !== current) return;
    refused = p.willRetry === false ? refusal(turnError.parse(p.error)?.codexErrorInfo) : undefined;
  }
  function finish(raw: unknown) {
    const turn = completed.parse(raw);
    if (turn.id !== current) return;
    current = null;
    const info = turn.error?.codexErrorInfo;
    const failure = info == null ? refused : refusal(info);
    if (turn.status === 'failed' && failure) c.emit(failure);
    refused = undefined;
    c.complete(
      turn.status === 'completed' ? 'end' : turn.status === 'interrupted' ? 'interrupted' : 'error',
    );
  }
  const rpc = connection(c, async (method, p, id) => {
    if (id !== undefined) {
      if (!current || p.threadId !== threadId || p.turnId !== current) return;
      return answer(c, method, id, p);
    }
    if (p.threadId !== undefined && p.threadId !== threadId) return;
    if (method !== 'account/rateLimits/updated' && p.threadId !== threadId) return;
    if (p.turnId !== undefined && p.turnId !== current) {
      if (
        current === null &&
        method === 'item/completed' &&
        record.safeParse(p.item).data?.type === 'contextCompaction'
      )
        for (const event of decode('codex', { method, params: p })) c.emit(event);
      return;
    }
    if (method === 'error') return noteTurnError(p);
    if (method === 'turn/completed') return finish(p.turn);
    if (method === 'thread/tokenUsage/updated') c.report(p);
    for (const e of decode('codex', { method, params: p })) c.emit(e);
  });
  await rpc.request('initialize', { clientInfo: { name: 'koda', version: '1' } });
  rpc.write({ method: 'initialized' });
  const result = established.safeParse(
    await rpc.request(c.id ? 'thread/resume' : 'thread/start', args),
  );
  if (
    !result.success ||
    result.data.approvalPolicy !== args.approvalPolicy ||
    result.data.sandbox.type !== (args.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite') ||
    (c.id !== null && result.data.thread.id !== c.id)
  )
    throw new KodaError('runtime.blocked_by_policy');
  threadId = result.data.thread.id;
  const input = (text: string) => [{ type: 'text', text, text_elements: [] }];
  return {
    id: threadId,
    async send(message) {
      const response = await rpc.request('turn/start', {
        threadId,
        input: input(message),
        ...(c.launch.effort && c.start.model.effort ? { effort: c.start.model.effort } : {}),
      });
      current = z.object({ turn: z.object({ id: identifier }) }).parse(response).turn.id;
      if (c.interrupted)
        void rpc.request('turn/interrupt', { threadId, turnId: current }).catch(c.fail);
    },
    async interrupt() {
      if (current) await rpc.request('turn/interrupt', { threadId, turnId: current });
    },
    async steer(message) {
      await rpc.request('turn/steer', { threadId, expectedTurnId: current, input: input(message) });
    },
    async compact() {
      await rpc.request('thread/compact/start', { threadId });
    },
    async close() {
      c.proc.endInput();
    },
  };
}
