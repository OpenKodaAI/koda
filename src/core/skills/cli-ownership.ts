import { lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { KodaError } from '../kernel';
import { workingRoot } from './cli-root';
import type { Checkout } from './cli-store';
import { exact } from './disk';
import { hash } from './files';
import type { Context } from './records';

type Copy = Omit<Checkout, 'refs'>;
type Purpose = 'checkout' | 'edit';

export function directoryKey(path: string) {
  exact(path);
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n) throw new KodaError('guardrail.denied');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function digest(ctx: Context, kind: Purpose, item: Copy, physical: string) {
  const { root, dir, skillId, version, treeHash } = item;
  const working = workingRoot(ctx, root);
  const keys = [working, root, dirname(dir), physical].map(directoryKey);
  return hash(JSON.stringify([kind, skillId, version, treeHash, root, dir, keys]));
}

// The directory inode survives publication by rename. Seal it before the destination is visible.
export function seal(ctx: Context, kind: Purpose, item: Copy, physical: string) {
  if (!ctx.cli) throw new KodaError('guardrail.denied');
  return ctx.cli.ownership.issue(item.skillId, digest(ctx, kind, item, physical));
}

export function authenticate(ctx: Context, kind: Purpose, item: Copy, physical = item.dir) {
  if (
    !item.proof ||
    !ctx.cli?.ownership.accepts(item.skillId, digest(ctx, kind, item, physical), item.proof)
  )
    throw new KodaError('guardrail.denied');
}
