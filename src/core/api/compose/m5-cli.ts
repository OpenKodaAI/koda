import { delimiter, isAbsolute, posix } from 'node:path';
import * as z from 'zod';
import type { ConnectMode } from '@koda/contracts/entities/integrations';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError, type Clock } from '../../kernel';
import { resolveLaunchExecutable } from '../../mcp';
import type { ProcessSpawner, SpawnedProcess } from '../../processes';
import { inheritedEnvironment } from '../../secrets';
import type { ProcessesArea } from './processes';
import type { Kernel } from './types';

type Binary = 'gh' | 'glab';
type Context = Pick<Kernel, 'clock' | 'db'>;
const LIMIT = 16 * 1024;
const TIMEOUT_MS = 5000;
const credential = z
  .string()
  .max(LIMIT)
  .regex(/^[!-~]+$/);
const tools = z.enum(['gh', 'glab']);
const domain = z.hostname();
function expired(): never {
  throw new KodaError('integrations.account_expired', { params: { reason: 'cli_logged_out' } });
}
function denied(): never {
  throw new KodaError('integrations.host_not_allowed');
}
function check(binary: Binary, host: string) {
  const parsed = URL.parse('https://' + host);
  if (
    !tools.safeParse(binary).success ||
    !parsed ||
    parsed.host !== host ||
    parsed.hostname.endsWith('.') ||
    !domain.safeParse(parsed.hostname).success ||
    parsed.port === '0'
  )
    denied();
  if (parsed.hostname === (binary === 'gh' ? 'gitlab.com' : 'github.com')) denied();
}
function probeHost(k: Context, binary: Binary, mode: ConnectMode) {
  const forge = binary === 'gh' ? 'github' : 'gitlab';
  const fallback = forge + '.com';
  if (mode.kind !== 'reconnect') return fallback;
  const base = k.db.conn
    .prepare('SELECT base_url FROM integration_accounts WHERE id=? AND integration_id=?')
    .pluck()
    .get(mode.accountId, forge);
  if (base === null) return fallback;
  const url = typeof base === 'string' ? URL.parse(base) : null;
  if (!url || url.protocol !== 'https:' || url.origin !== base) denied();
  return url.host;
}
async function capture(clock: Clock, child: SpawnedProcess, signal: AbortSignal) {
  const bytes = Buffer.alloc(LIMIT + 2);
  let size = 0;
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    child.kill('SIGKILL');
  }
  const cancel = clock.setTimer(TIMEOUT_MS, stop);
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  child.stdout?.on('error', stop).on('data', (chunk: Buffer) => {
    if (stopped) return;
    if (size + chunk.length > bytes.length) return stop();
    size += chunk.copy(bytes, size);
  });
  child.stderr?.on('error', stop).resume();
  try {
    const { exitCode } = await child.exited;
    if (stopped || exitCode !== 0) expired();
    const result = credential.safeParse(bytes.toString('utf8', 0, size).replace(/\r?\n$/, ''));
    return result.success ? result.data : expired();
  } finally {
    bytes.fill(0);
    cancel();
    signal.removeEventListener('abort', stop);
  }
}

/**
 * Where Homebrew and the installers put `gh` and `glab`. An app that Finder or a desktop launcher
 * opens gets a PATH without these folders, and a CLI that is there would count as missing.
 */
export function installFolders(platform: NodeJS.Platform, source: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') return [];
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...(platform === 'linux' ? ['/home/linuxbrew/.linuxbrew/bin'] : []),
    ...(source.HOME ? [posix.join(source.HOME, '.local/bin')] : []),
  ];
}

export function createForgeCli(
  k: Context,
  spawner: ProcessSpawner,
  source: NodeJS.ProcessEnv,
  folders: readonly string[] = [],
) {
  const closing = new AbortController();
  const pending = new Set<Promise<string>>();
  const env = inheritedEnvironment({ source, platform: process.platform });
  const search = [env.PATH ?? '', ...folders].join(delimiter);
  async function run(binary: Binary, host: string, signal: AbortSignal) {
    check(binary, host);
    try {
      signal.throwIfAborted();
      const cwd = env.HOME ?? env.USERPROFILE;
      if (!cwd || !isAbsolute(cwd)) expired();
      const command = await resolveLaunchExecutable(binary, search);
      if (!command || /\.(bat|cmd)$/i.test(command)) expired();
      signal.throwIfAborted();
      const args =
        binary === 'gh'
          ? ['auth', 'token', '--hostname', host]
          : ['config', 'get', 'token', '--host', host];
      const child = await spawner.spawn({
        owner: 'git',
        runId: null,
        stepId: null,
        command,
        args,
        cwd,
        env,
        stdin: 'ignore',
        sandboxed: false,
      });
      return await capture(k.clock, child, signal);
    } catch {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      return expired();
    }
  }
  async function cliToken(binary: Binary, host: string, signal?: AbortSignal) {
    const work = run(
      binary,
      host,
      signal ? AbortSignal.any([closing.signal, signal]) : closing.signal,
    );
    pending.add(work);
    try {
      return await work;
    } finally {
      pending.delete(work);
    }
  }
  return {
    cliToken,
    async cliAvailable(binary: Binary, mode: ConnectMode, caller: ConnectionCaller) {
      if (caller.principal !== 'local-desktop' || caller.signal?.aborted) return false;
      try {
        await cliToken(binary, probeHost(k, binary, mode), caller.signal);
        return true;
      } catch {
        return false;
      }
    },
    async close() {
      closing.abort();
      await Promise.allSettled(pending);
    },
  };
}

export function buildForgeCli(
  k: Context,
  area: { processes: Pick<ProcessesArea['processes'], 'spawner'> },
) {
  if (__KODA_TEST_HOOKS__) return createForgeCli(k, area.processes.spawner, {});
  const folders = installFolders(process.platform, process.env);
  return createForgeCli(k, area.processes.spawner, process.env, folders);
}
