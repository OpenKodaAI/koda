import { dirname, join, delimiter } from 'node:path';
import { KodaError, type Clock } from '../../kernel';
import type { ProcessSpawner } from '../../processes';
import { buildChildEnv } from '../../secrets';
import { executable } from './review';

export interface CommandDeps {
  mcpSpawner: ProcessSpawner;
  clock: Clock;
  root: string;
  env: Readonly<Record<string, string | undefined>>;
}
export function childEnv(
  deps: CommandDeps,
  temp: string,
  serverEnv: Record<string, string> = {},
  bin?: string,
) {
  const env = buildChildEnv({
    consumer: 'mcp-stdio',
    source: deps.env,
    platform: process.platform,
    set: { TEMP: temp, TMPDIR: temp, TMP: temp },
    serverEnv,
  });
  if (bin) env.PATH = [bin, env.PATH].filter(Boolean).join(delimiter);
  return env;
}

export async function runHelper(
  deps: CommandDeps,
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  env = childEnv(deps, cwd),
  timeout = 120_000,
) {
  if (signal.aborted) throw new KodaError('rpc.cancelled');
  const child = await deps.mcpSpawner.spawn({
    owner: 'mcp',
    runId: null,
    stepId: null,
    command,
    args,
    cwd,
    env,
    stdin: 'ignore',
    sandboxed: false,
  });
  let failed = false;
  const stop = () => {
    failed = true;
    child.kill('SIGKILL');
  };
  const cancel = deps.clock.setTimer(timeout, stop);
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  const chunks: Buffer[] = [];
  let size = 0;
  child.stdout?.on('data', (data: Buffer) => {
    size += data.length;
    if (size > 1024 * 1024) {
      if (!failed) stop();
      return;
    }
    chunks.push(data);
  });
  child.stderr?.resume();
  try {
    const result = await child.exited;
    if (signal.aborted) throw new KodaError('rpc.cancelled');
    if (failed || result.exitCode !== 0) throw new KodaError('mcp.install_failed');
    return Buffer.concat(chunks).toString('utf8').trim();
  } finally {
    cancel();
    signal.removeEventListener('abort', stop);
  }
}
export type Kind = 'node' | 'uv';
export function npmCli(node: string) {
  return join(
    dirname(node),
    ...(process.platform === 'win32' ? [] : ['..', 'lib']),
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  );
}
export function runtimeVersion(text: string) {
  return /^(?:v|uv )?(\d+\.\d+\.\d+)(?:\s.*)?$/.exec(text)?.[1];
}
function minimumVersion(kind: Kind, version: string) {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return kind === 'uv' ? major > 0 || minor >= 4 : major >= 20;
}
export async function systemRuntime(deps: CommandDeps, kind: Kind, signal: AbortSignal) {
  const command = await executable(kind, deps.env.PATH ?? '');
  if (!command || /\.(bat|cmd)$/i.test(command)) return;
  try {
    const check = (argv: string[]) =>
      runHelper(
        deps,
        command,
        argv,
        dirname(command),
        signal,
        childEnv(deps, deps.root),
        5000,
      ).then(runtimeVersion);
    const version = await check(['--version']);
    if (!version) return;
    if (!minimumVersion(kind, version)) return;
    if (
      kind === 'node' &&
      Number((await check([npmCli(command), '--version']))?.split('.')[0] ?? 0) < 9
    )
      return;
    return { version, command, source: 'system' as const, release: async () => {} };
  } catch {
    return undefined;
  }
}
