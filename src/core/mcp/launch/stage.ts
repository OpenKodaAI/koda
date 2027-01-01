import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import type { ConnectionTransport } from '../../provider-net';
import type { McpRuntimeEvent } from '@koda/contracts/entities/connection-flows';
import type { ManagedRuntimePin } from '../runtime-pins';
import { KodaError } from '../../kernel';
import { runHelper, runtimeVersion, type CommandDeps, type Kind } from './commands';
import { download } from './download';
import { unpackRuntime } from './unpack';
export function command(folder: string, kind: Kind) {
  if (process.platform === 'win32') return join(folder, kind + '.exe');
  return join(folder, kind === 'node' ? 'bin' : '', kind);
}
export async function stageRuntime(
  d: CommandDeps & { transport: ConnectionTransport },
  pin: ManagedRuntimePin,
  temp: string,
  stage: string,
  signal: AbortSignal,
  progress: (item: McpRuntimeEvent) => void,
) {
  const { kind, version } = pin;
  const archive = join(temp, 'download');

  progress({ step: 'download', pct: 0, done: false });
  await download(d.transport, pin, archive, signal);
  progress({ step: 'verify', pct: 50, done: false });
  await mkdir(stage, { mode: 0o700 });
  progress({ step: 'unpack', pct: 60, done: false });
  await unpackRuntime(archive, stage, pin.os === 'win32', signal);
  progress({ step: 'check', pct: 90, done: false });
  const actual = await runHelper(
    d,
    command(stage, kind),
    ['--version'],
    stage,
    signal,
    undefined,
    5000,
  );
  if (runtimeVersion(actual) !== version) throw new KodaError('mcp.runtime_verify_failed');
}
