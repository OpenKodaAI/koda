import { Buffer } from 'node:buffer';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import * as z from 'zod';
import { KodaError, sameFileIdentity, type Clock } from '../../kernel';
import { sendRuntimeRequest, type BridgeEndpoint } from '../../provider-net';
import { deliver, frames, relayMcp, type Send, type Streams } from './relay';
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
const result = z.object({
  hookSpecificOutput: z.object({
    hookEventName: z.literal('PreToolUse'),
    permissionDecision: z.enum(['allow', 'deny', 'ask']),
  }),
});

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
    const send: (path: '/mcp' | '/pre-tool-use') => Send = (path) => (body, signal) =>
      sendRuntimeRequest({ endpoint, token, random, clock, ...(signal && { signal }) }, path, body);
    if (mcp) return await relayMcp(streams, send('/mcp'), clock);
    for await (const body of frames(streams.stdin, false)) {
      const decision = result.parse(
        JSON.parse((await send('/pre-tool-use')(body)).toString('utf8')),
      );
      if (!(await deliver(streams.stdout, decision, clock))) return 2;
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
