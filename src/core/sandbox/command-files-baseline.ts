import { lstatSync, realpathSync } from 'node:fs';
import * as z from 'zod';
import { KodaError } from '../kernel';
import { pathKey } from './instruction-guard';

export const baseline = z.array(z.tuple([z.string(), z.string(), z.string().nullable()]));
export type Baseline = z.infer<typeof baseline>;

const ROOT_MARKER = 'cli-root:';
export function cliRoot(root: string, platform: NodeJS.Platform): Baseline[number] {
  const key = ROOT_MARKER + pathKey(root, platform);
  const stat = lstatSync(root, { bigint: true, throwIfNoEntry: false });
  if (!stat) return [key, 'absent', null];
  if (!stat.isDirectory() || stat.ino === 0n || realpathSync.native(root) !== root)
    throw new KodaError('guardrail.scope_race');
  return [key, [stat.dev, stat.ino, stat.birthtimeNs].join(':'), null];
}

// Legacy and shell baselines contain only hexadecimal path keys.
export function checkRoots(
  roots: readonly string[],
  before: Baseline,
  platform: NodeJS.Platform,
  live = false,
) {
  const stored = before.filter(([key]) => key.startsWith(ROOT_MARKER));
  if (!stored.length) return;
  if (stored.length !== roots.length) throw new KodaError('guardrail.scope_race');
  roots.forEach((path, index) => {
    const [key, identity] = cliRoot(path, platform);
    const saved = stored[index];
    if (!saved || saved[0] !== key || (identity !== saved[1] && !(live && saved[1] === 'absent')))
      throw new KodaError('guardrail.scope_race');
  });
}
