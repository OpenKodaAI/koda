import * as z from 'zod';
import { KodaError } from '../../kernel';
import { thread } from './config';
import { codexRequests } from './codex-requests';
import { connection, identifier, type RequestId } from './codex-rpc';
import { decode, signedOut, usageLimit } from './events';
import type { Channel, Protocol } from './protocol';
import { record } from './usage';

type Params = Record<string, unknown>;
const turnError = z.object({ codexErrorInfo: z.unknown().optional() }).nullish();
const completed = z.object({ id: identifier, status: z.string(), error: turnError });
const established = z.object({
  thread: z.object({ id: identifier }),
  approvalPolicy: z.string(),
  sandbox: z.object({ type: z.string() }),
});
const Started = z.object({ id: identifier, parentThreadId: z.string().nullish() });
const Turn = z.object({ id: identifier, rootTurnId: z.string().nullish() });
const Helper = z.object({ type: z.literal('subAgentActivity'), agentThreadId: identifier });
const Message = z.object({ type: z.literal('agentMessage'), id: identifier, text: z.string() });
const Resolved = z.object({ requestId: z.union([z.string(), z.number()]) });
const MAX_HELPERS = 256;

/** The codes of a failed turn that Koda acts on. Any other value stays a generic failure. */
function refusal(info: unknown) {
  if (info === 'usageLimitExceeded') return usageLimit();
  return info === 'unauthorized' ? signedOut() : undefined;
}

/**
 * The helpers that Codex starts for a turn run in threads of their own. Their questions and calls
 * belong to the turn that started them; their words are for the model (R5856).
 */
function helperThreads(own: () => { thread: string | null; turn: string | null }) {
  const ids = new Set<string>();
  const add = (id: string) => {
    if (id !== own().thread && ids.size < MAX_HELPERS) ids.add(id);
  };
  return {
    has: (id: unknown) => typeof id === 'string' && ids.has(id),
    learn(method: string, p: Params) {
      if (method === 'thread/started') {
        const started = Started.safeParse(p.thread).data;
        const parent = started?.parentThreadId;
        if (started && parent && (parent === own().thread || ids.has(parent))) add(started.id);
      } else if (method === 'turn/started') {
        const root = Turn.safeParse(p.turn).data?.rootTurnId;
        if (root && root === own().turn && typeof p.threadId === 'string') add(p.threadId);
      } else if (
        method.startsWith('item/') &&
        (p.threadId === own().thread || this.has(p.threadId))
      ) {
        const helper = Helper.safeParse(p.item).data;
        if (helper) add(helper.agentThreadId);
      }
    },
  };
}

/** Text that arrives whole, and a gap between two messages that follow each other. */
function speaker(c: Channel) {
  const streamed = new Set<string>();
  let last: string | null = null;
  const gap = (id: string) => {
    const between = last !== null && last !== id ? '\n\n' : '';
    last = id;
    return between;
  };
  return {
    delta(p: Params) {
      const id = identifier.safeParse(p.itemId).data ?? 'text';
      streamed.add(id);
      return { ...p, delta: gap(id) + z.string().parse(p.delta) };
    },
    /** A message that Codex sends at once has no deltas, such as a question it does not wait for. */
    whole(raw: unknown) {
      const message = Message.safeParse(raw).data;
      if (!message || streamed.has(message.id) || !message.text) return;
      const text = gap(message.id) + message.text;
      c.emit({ type: 'text.delta', blockId: message.id.slice(0, 64), text });
    },
    pause: () => void (last = null),
    clear() {
      streamed.clear();
      last = null;
    },
  };
}

export async function codex(c: Channel): Promise<Protocol> {
  const args = thread(c.start, c.launch, c.oneShot);
  let current: string | null = null;
  let starting = false;
  let ended: string | null = null;
  let refused: ReturnType<typeof refusal>;
  let threadId: string | null = null;
  const helpers = helperThreads(() => ({ thread: threadId, turn: current }));
  const requests = codexRequests(c);
  const speech = speaker(c);
  const open = new Map<RequestId, AbortController>();
  function noteTurnError(p: Params) {
    if (!current || p.turnId !== current) return;
    refused = p.willRetry === false ? refusal(turnError.parse(p.error)?.codexErrorInfo) : undefined;
  }
  function begin(id: string) {
    if (ended === id) return;
    current = id;
    starting = false;
  }
  function finish(raw: unknown) {
    const turn = completed.parse(raw);
    if (turn.id !== current) return;
    current = null;
    ended = turn.id;
    requests.clear();
    speech.clear();
    const info = turn.error?.codexErrorInfo;
    const failure = info == null ? refused : refusal(info);
    if (turn.status === 'failed' && failure) c.emit(failure);
    refused = undefined;
    c.complete(
      turn.status === 'completed' ? 'end' : turn.status === 'interrupted' ? 'interrupted' : 'error',
    );
  }
  /** Of a helper, Koda shows what it does and counts what it uses. */
  function fromHelper(method: string, p: Params) {
    if (!current) return;
    if (method === 'thread/tokenUsage/updated') return c.report(p);
    if (!method.startsWith('item/')) return;
    requests.follow(method, p.item);
    for (const event of decode('codex', { method, params: p }))
      if ('callId' in event || event.type === 'file.changed') c.emit(event);
  }
  function notice(method: string, p: Params) {
    // Codex gave up a question that Koda still shows, for example one with a time limit.
    if (method === 'serverRequest/resolved') return open.get(Resolved.parse(p).requestId)?.abort();
    helpers.learn(method, p);
    if (helpers.has(p.threadId)) return fromHelper(method, p);
    if (p.threadId !== undefined && p.threadId !== threadId) return;
    if (method !== 'account/rateLimits/updated' && p.threadId !== threadId) return;
    // The first question of a turn can arrive before the reply that names the turn.
    if (method === 'turn/started' && starting) return begin(Turn.parse(p.turn).id);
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
    if (method === 'item/started' || method === 'item/completed') requests.follow(method, p.item);
    if (method === 'item/completed') speech.whole(p.item);
    const params = method === 'item/agentMessage/delta' ? speech.delta(p) : p;
    for (const event of decode('codex', { method, params })) {
      if (event.type === 'tool.requested') speech.pause();
      c.emit(event);
    }
  }
  const rpc = connection(c, {
    notice,
    async question(method: string, p: Params, id: RequestId) {
      const own = p.threadId === threadId && (p.turnId == null || p.turnId === current);
      if (!current || !(own || helpers.has(p.threadId))) return undefined;
      const withdrawn = new AbortController();
      open.set(id, withdrawn);
      try {
        return await requests.answer(method, p, id, withdrawn.signal);
      } finally {
        open.delete(id);
      }
    },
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
      starting = true;
      ended = null;
      const response = await rpc.request('turn/start', {
        threadId,
        input: input(message),
        ...(c.launch.effort && c.start.model.effort ? { effort: c.start.model.effort } : {}),
      });
      begin(z.object({ turn: z.object({ id: identifier }) }).parse(response).turn.id);
      if (c.interrupted && current)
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
