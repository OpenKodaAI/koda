import { Buffer } from 'node:buffer';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import * as z from 'zod';
import { KodaError, sameFileIdentity, type Clock } from '../../kernel';
import { sendRuntimeRequest, type BridgeEndpoint } from '../../provider-net';
type Streams = { stdin: NodeJS.ReadableStream; stdout: NodeJS.WritableStream };
const failed = () => new KodaError('runtime.hook_unreachable');
const path = z.string().max(4096).refine(isAbsolute);
const port = z
  .string()
  .regex(/^\d{1,5}$/)
  .transform(Number)
  .pipe(z.int().min(1).max(65535));
function options(args: readonly string[]): { endpoint: BridgeEndpoint; tokenFile?: string } {
  const [flag, value, fileFlag, file] = args;
  if (![2, 4].includes(args.length) || (args.length === 4 && fileFlag !== '--token-file'))
    throw failed();
  if (flag !== '--socket' && flag !== '--port') throw failed();
  const endpoint =
    flag === '--socket' ? { socketPath: path.parse(value) } : { port: port.parse(value) };
  return { endpoint, ...(fileFlag ? { tokenFile: path.parse(file) } : {}) };
}
function privateMode(stat: Stats) {
  return (
    process.platform === 'win32' || ((stat.mode & 0o077) === 0 && stat.uid === process.getuid?.())
  );
}

const maxTokenBytes = 256;
async function tokenIdentity(file: string) {
  const parent = await lstat(dirname(file));
  const stat = await lstat(file);
  if (
    !parent.isDirectory() ||
    !privateMode(parent) ||
    !stat.isFile() ||
    !privateMode(stat) ||
    stat.nlink !== 1 ||
    stat.size > maxTokenBytes ||
    (await realpath(file)) !== file
  )
    throw failed();
  return stat;
}

async function privateToken(file: string) {
  const initial = await tokenIdentity(file);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      !sameFileIdentity(initial, stat) ||
      stat.nlink !== 1 ||
      !privateMode(stat)
    )
      throw failed();
    const data = Buffer.alloc(maxTokenBytes + 1);
    const { bytesRead } = await handle.read(data);
    if (bytesRead !== stat.size || !sameFileIdentity(stat, await tokenIdentity(file)))
      throw failed();
    return data.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}
const limit = 1_048_576;
async function* frames(input: NodeJS.ReadableStream, mcp: boolean) {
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
const result = z.object({
  hookSpecificOutput: z.object({
    hookEventName: z.literal('PreToolUse'),
    permissionDecision: z.enum(['allow', 'deny', 'ask']),
  }),
});
const rpcId = z.union([z.string().max(128), z.int()]);
const rpcRequest = z.object({
  jsonrpc: z.literal('2.0'),
  id: rpcId.optional(),
  method: z.string(),
});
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

/** A call that no answer could match is refused before the bridge acts on it. */
function callOf(body: Buffer, mcp: boolean) {
  return mcp ? rpcRequest.parse(JSON.parse(body.toString('utf8'))) : undefined;
}

function parseReply(call: ReturnType<typeof callOf>, response: Buffer) {
  if (!call) return result.parse(JSON.parse(response.toString('utf8')));
  const { id } = call;
  if (!response.length && id === undefined) return;
  const reply = rpcResult.parse(JSON.parse(response.toString('utf8')));
  if (reply.id !== id) throw failed();
  return reply;
}

function deliver(stdout: Streams['stdout'], value: unknown, clock: Clock) {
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

async function connection(args: readonly string[], env: Readonly<NodeJS.ProcessEnv>) {
  if (args[0] === 'mcp' || args[0] === 'pre-tool-use') args = args.slice(1);
  const { endpoint, tokenFile } = options(args);
  const token = tokenFile ? await privateToken(tokenFile) : env.KODA_BRIDGE_TOKEN;
  if (!token) throw failed();
  return { endpoint, token };
}

export async function runRuntimeHelper(
  args: readonly string[],
  streams: Streams,
  env: Readonly<NodeJS.ProcessEnv>,
  random: (n: number) => Buffer,
  clock: Clock,
): Promise<number> {
  const mcp = args[0] === 'mcp';
  try {
    const { endpoint, token } = await connection(args, env);
    for await (const body of frames(streams.stdin, mcp)) {
      const call = callOf(body, mcp);
      const response = await sendRuntimeRequest(
        { endpoint, token, random, clock },
        mcp ? '/mcp' : '/pre-tool-use',
        body,
      );
      const reply = parseReply(call, response);
      if (reply && !(await deliver(streams.stdout, reply, clock))) return mcp ? 1 : 2;
    }
    return 0;
  } catch {
    if (mcp) return 1;
    const denial = {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
    };
    return (await deliver(streams.stdout, denial, clock)) ? 0 : 2;
  }
}
