import { Buffer } from 'node:buffer';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';

export type Streams = { stdin: NodeJS.ReadableStream; stdout: NodeJS.WritableStream };
export type Send = (body: Buffer, signal?: AbortSignal) => Promise<Buffer>;
const failed = () => new KodaError('runtime.hook_unreachable');
const limit = 1_048_576;
export async function* frames(input: NodeJS.ReadableStream, mcp: boolean) {
  let buffer: Buffer = Buffer.alloc(0);
  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, Buffer.from(chunk as Uint8Array)]);
    let index: number;
    while (mcp && (index = buffer.indexOf(10)) !== -1) {
      if (index > limit) throw failed();
      if (index > 0) yield buffer.subarray(0, index);
      buffer = buffer.subarray(index + 1);
    }
    if (buffer.length > limit) throw failed();
  }
  if (buffer.length) yield buffer;
  else if (!mcp) throw failed();
}

export function deliver(stdout: Streams['stdout'], value: unknown, clock: Clock) {
  const line = JSON.stringify(value) + '\n';
  return new Promise<boolean>((resolve) => {
    const fail = () => {
      cancel();
      resolve(false);
    };
    const cancel = clock.setTimer(10_000, fail);
    stdout.once('error', fail);
    try {
      stdout.write(line, (error) => {
        // Node emits an error after invoking the failed write callback.
        if (error) return fail();
        stdout.off('error', fail);
        cancel();
        resolve(true);
      });
    } catch {
      fail();
    }
  });
}

const rpcId = z.union([z.string().max(128), z.int()]);
const rpcRequest = z.object({
  jsonrpc: z.literal('2.0'),
  id: rpcId.optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
type Call = z.output<typeof rpcRequest>;
const rpcResult = z
  .object({
    jsonrpc: z.literal('2.0'),
    id: rpcId,
    result: z.unknown().optional(),
    error: z
      .object({ code: z.int(), message: z.string(), data: z.unknown().optional() })
      .optional(),
  })
  .refine((reply) => Object.hasOwn(reply, 'result') !== Object.hasOwn(reply, 'error'));
const cancelled = z.object({ requestId: rpcId });

function parseReply({ id }: Call, response: Buffer) {
  if (!response.length && id === undefined) return;
  const reply = rpcResult.parse(JSON.parse(response.toString('utf8')));
  if (reply.id !== id) throw failed();
  return reply;
}

/**
 * Carries the calls of one CLI until it closes its end (R5851). Each call has a connection of its
 * own, so one that waits for a person holds no other back. A call that fails gets an error for an
 * answer: the program stays, because without it every later tool of the session is gone.
 */
export async function relayMcp(streams: Streams, send: Send, clock: Clock): Promise<number> {
  const waiting = new Map<Call['id'], AbortController>();
  const work = new Set<Promise<void>>();
  let output = Promise.resolve(true);
  let stop: () => void = () => undefined;
  const broken = new Promise<'broken'>((resolve) => {
    stop = () => resolve('broken');
  });
  /** Whole lines, one after the other. */
  function answer(value: unknown) {
    output = output.then(async (good) => good && (await deliver(streams.stdout, value, clock)));
    return output;
  }
  async function carry(call: Call, body: Buffer) {
    const { id } = call;
    const own = new AbortController();
    if (id !== undefined) waiting.set(id, own);
    let reply: unknown;
    try {
      reply = parseReply(call, await send(body, own.signal));
    } catch {
      const error = { code: -32603, message: 'runtime.hook_unreachable' };
      reply = id === undefined ? undefined : { jsonrpc: '2.0', id, error };
    } finally {
      if (waiting.get(id) === own) waiting.delete(id);
    }
    // The CLI gave up the call, so it expects nothing (MCP `notifications/cancelled`).
    if (reply === undefined || own.signal.aborted) return;
    if (!(await answer(reply))) stop();
  }
  const source = frames(streams.stdin, true);
  for (;;) {
    const next = await Promise.race([source.next(), broken]);
    if (next === 'broken') return 1;
    if (next.done) break;
    // A frame that no answer could match ends the program before the bridge acts on it.
    const call = rpcRequest.parse(JSON.parse(next.value.toString('utf8')));
    if (call.id === undefined && call.method === 'notifications/cancelled') {
      waiting.get(cancelled.safeParse(call.params).data?.requestId)?.abort();
      continue;
    }
    const job = carry(call, next.value).finally(() => work.delete(job));
    work.add(job);
  }
  const end = await Promise.race([Promise.all(work), broken]);
  return end === 'broken' ? 1 : 0;
}
