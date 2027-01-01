import { KodaError } from '../../../kernel';
import { ensureProgram } from '../../windows/install';
import { failed, type InstallerDeps, type RunStep } from '../installer';
import type { HelperName, HostInstaller } from '../ports';
import { root } from './run-scripts';
import { WindowsPathSchema } from './shell';

const PROGRAMS = ['kodaWinsup', 'kodaHook', 'kodaDesk'] as const;
type Program = (typeof PROGRAMS)[number];
const known = (name: HelperName): name is Program => PROGRAMS.some((one) => one === name);

/** The folder of Koda on a Windows host. */
export async function rootOf(
  host: Parameters<RunStep>[0],
  step: Parameters<RunStep>[1],
  run: RunStep,
  signal: AbortSignal,
): Promise<string> {
  const answer = await run(host, step, root, signal);
  const at = WindowsPathSchema.safeParse('words' in answer ? answer.words : '');
  if (!at.success) throw failed(step, 'home');
  return at.data;
}

/** Brings a program of Koda to a Windows host (L24b §2.6, §5.30). */
export function createWindowsHelpers(
  { builds, ids }: InstallerDeps,
  run: RunStep,
): HostInstaller['ensureHelper'] {
  return async (host, name, signal) => {
    if (!known(name))
      throw new KodaError('host.unsupported_platform', { params: { target: host.target } });
    const { namespace, script, upload } = host;
    const newMark = () => 'koda-' + ids.ulid();
    const at = await rootOf(host, 'inspect', run, signal);
    const arm = host.target === 'win32-arm64';
    return ensureProgram(
      name,
      { namespace, script, upload, root: at, newMark, arm },
      builds,
      signal,
    );
  };
}
