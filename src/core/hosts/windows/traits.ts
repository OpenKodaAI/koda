import type { WindowsCaps } from '@koda/contracts/entities/host-capabilities';
import * as z from 'zod';
import type { HostTraits } from '../ports';
import { askOnce } from './ask';
import type { Tier } from './launch';
import { requestOf, type WorkDeps } from './work';

/** What the card of a Windows host says about it (L24b §5.30, `WindowsCaps`). */

const ViaSchema = z.object({ via: z.enum(['wmi', 'breakaway', 'scheduled-task']) });
const DETACH_MS = 60_000;

/** Leaves a command that does nothing behind, and hears which way worked. */
export async function detachOf(
  { link, clock, tier }: WorkDeps,
  use: { dir: string; id: string; cwd: string; namespace: string },
): Promise<WindowsCaps['detach']> {
  const { dir, cwd, namespace } = use;
  const id = `probe-${use.id}`;
  const nothing = { argv: ['cmd.exe', '/d', '/c', 'exit', '0'], cwd, env: {} };
  const request = requestOf(nothing, { dir, id, job: `${namespace}-${id}` });
  const answer = await askOnce(link, clock, tier, ['detach', 'run'], request, {
    ...{ class: 'short', timeoutMs: DETACH_MS },
  });
  const said = ViaSchema.safeParse(answer);
  return said.success ? said.data.via : 'none';
}

export function traitsOf(
  tier: Tier,
  detach: WindowsCaps['detach'],
  /** `koda-hook.exe` runs there, so an agent CLI has a way to ask (L24b §5.31). */
  cliHelper: boolean,
): HostTraits {
  const first = tier.name === 'winsup';
  return {
    watch: first ? 'native' : 'polling',
    windows: {
      driver: tier.name,
      detach,
      treeKill: first ? 'job' : 'taskkill',
      atomicWrite: first ? 'write-through' : 'replace',
      // A tab of Koda does not come back to a terminal of a Windows host yet (R4773).
      durableTerminals: false,
      // The line for the `sh` of Git serves both. Koda has no program for this on Windows (R4774).
      gitCredential: 'env',
      cliHelper,
      crashDumpGuard: false,
    },
  };
}
