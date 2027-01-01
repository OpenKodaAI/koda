import * as z from 'zod';
import type { WriteTx } from '../../db';
import type { SyncCtx } from './context';
import type { UpstreamSelf } from './ports';

/** Who an account is at the tracker, as it said last. */

const Self = z.object({
  id: z.string(),
  name: z.string(),
  siteId: z.string(),
  /** The credential that was asked: another one can be of another person. */
  credential: z.string().nullable().default(null),
});
const key = (accountId: string) => `task-sync.self:${accountId}`;

export function selfOf(
  { meta }: Pick<SyncCtx, 'meta'>,
  accountId: string,
): (UpstreamSelf & { credential: string | null }) | undefined {
  const parsed = Self.safeParse(meta.get(key(accountId)));
  return parsed.success ? parsed.data : undefined;
}

export function keepSelf(
  ctx: Pick<SyncCtx, 'meta'>,
  tx: WriteTx,
  accountId: string,
  { id, name, siteId }: UpstreamSelf,
  credential: string | null,
) {
  ctx.meta.set(tx, key(accountId), { id, name, siteId, credential });
}

/** The labels a link's tracker has, so that one added here is known to exist there (R4283). */
const labelsKey = (linkId: string) => `task-sync.labels:${linkId}`;
const Names = z.array(z.string());

export function labelsOf({ meta }: Pick<SyncCtx, 'meta'>, linkId: string): readonly string[] {
  const parsed = Names.safeParse(meta.get(labelsKey(linkId)));
  return parsed.success ? parsed.data : [];
}

export function keepLabels(
  ctx: Pick<SyncCtx, 'meta'>,
  tx: WriteTx,
  linkId: string,
  names: readonly string[],
): void {
  ctx.meta.set(tx, labelsKey(linkId), [...names]);
}
