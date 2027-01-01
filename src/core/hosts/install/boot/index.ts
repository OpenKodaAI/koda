import * as z from 'zod';
import { KodaError } from '../../../kernel';
import type { InstallHost } from '../ports';
import type { RunStep } from '../installer';
import { NamespaceSchema, type Reason } from '../shell';
import { bootPlan, type BootPlace, type BootPlan } from './plan';
import { installLinux, installMac, removePosix } from './posix';
import { installWindows, removeWindows } from './windows';

export {
  adminCommand,
  adminUndo,
  bootPlan,
  type BootFile,
  type BootPlace,
  type BootPlan,
} from './plan';

/** What the host said after it was set up. */
export interface BootState {
  startsAt: 'boot' | 'login';
  user: string;
}
/** The user of the host as it names itself. It goes into a command that a person copies. */
const Said = z.tuple([
  z.enum(['boot', 'login']),
  z
    .string()
    .min(1)
    .max(256)
    // eslint-disable-next-line no-control-regex -- a name with a control character is refused
    .regex(/^[^\u0000-\u001f\u007f]+$/),
]);

const FAILURES: readonly Reason[] = [
  ...['no_manager', 'not_enabled', 'not_ours', 'missing', 'denied', 'disk_full'],
  ...['read_only', 'failed'],
] as Reason[];

export const bootFailed = (os: string, step: string) =>
  new KodaError('host.boot_service_failed', { params: { os, step } });

/** Puts exactly the texts of the plan there (L24b §5.33.5). */
export async function installBoot(
  run: RunStep,
  host: InstallHost,
  place: BootPlace,
  signal: AbortSignal,
): Promise<BootState> {
  const namespace = NamespaceSchema.parse(place.namespace);
  const plan = bootPlan(place);
  if (!plan) throw bootFailed(place.os, 'unsupported');
  const script = SCRIPTS[place.os]?.(namespace, plan);
  if (script === undefined) throw bootFailed(place.os, 'unsupported');
  const answer = await run(host, 'boot', script, signal, { except: FAILURES });
  if ('reason' in answer) throw bootFailed(place.os, answer.reason);
  const [startsAt, ...rest] = answer.words.split(' ');
  const said = Said.safeParse([startsAt, rest.join(' ')]);
  if (!said.success) throw bootFailed(place.os, 'failed');
  return { startsAt: said.data[0], user: said.data[1] };
}

const SCRIPTS: Readonly<Record<string, (namespace: string, plan: BootPlan) => string>> = {
  linux: installLinux,
  darwin: installMac,
  windows: installWindows,
};

export const removeBootScript = (windows: boolean, namespace: string): string =>
  (windows ? removeWindows : removePosix)(NamespaceSchema.parse(namespace));
