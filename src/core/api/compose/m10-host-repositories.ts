import type { InstallTriggerV1 } from '@koda/contracts/link/automations';
import { idSchema } from '@koda/contracts/schemas/ids';
import * as z from 'zod';
import type { WriteTx } from '../../db';
import type { ForgeTarget } from '../../forge';
import type { Kernel } from './types';

/**
 * The repositories that the triggers of a host follow (L18 §5.13.2, R5133). A desktop asks Git
 * where a project is. Here is no copy to ask, so what the desktop said is kept.
 */

const RepoIdSchema = idSchema('rep');
const KEY = 'intake.repositories';
const WatchedSchema = z.object({
  provider: z.enum(['github', 'gitlab', 'bitbucket']),
  host: z.string(),
  path: z.string(),
  format: z.enum(['sha1', 'sha256']),
  accountId: z.string(),
});
type Watched = z.infer<typeof WatchedSchema>;
type Repository = NonNullable<InstallTriggerV1['repositories']>[number];

/** Nobody can open this one, and no checkout has such a path. */
const pathOf = (id: string) => `watched:${id}`;

const all = (meta: Kernel['meta']) => (meta.get(KEY) ?? {}) as Record<string, unknown>;

export const watchedRepositories =
  ({ meta }: Pick<Kernel, 'meta'>) =>
  (repoId: string): (Watched & { repoId: string }) | undefined => {
    const found = WatchedSchema.safeParse(all(meta)[repoId]).data;
    return found && { repoId, ...found };
  };

/** What is read of them belongs to a row of `repos`. It is not trusted, so nothing else uses it. */
export function writeRepositories(
  { clock, meta }: Pick<Kernel, 'clock' | 'meta'>,
  tx: WriteTx,
  accountId: string,
  repositories: readonly Repository[],
): void {
  const now = clock.now();
  const put = tx.conn.prepare(
    `insert into repos (id, path, name, owner, forge, forge_base_url, object_format,
       default_branch, created_at, updated_at)
     values (@id, @at, @name, @owner, @provider, @base, @format, @branch, @now, @now)
     on conflict (id) do update set name = excluded.name, owner = excluded.owner,
       forge_base_url = excluded.forge_base_url, default_branch = excluded.default_branch,
       updated_at = excluded.updated_at`,
  );
  const known = { ...all(meta) };
  for (const { id, branch, ...rest } of repositories) {
    const cut = rest.path.lastIndexOf('/');
    put.run({
      ...{ id, branch, now, at: pathOf(id), provider: rest.provider, format: rest.format },
      ...{ owner: rest.path.slice(0, cut), name: rest.path.slice(cut + 1) },
      base: `https://${rest.host}`,
    });
    known[id] = { ...rest, accountId } satisfies Watched;
  }
  meta.set(tx, KEY, known as never);
}

/** What a host has to know of the repositories that a trigger of this desktop follows. */
export function repositoriesOfTrigger(
  { db }: Pick<Kernel, 'db'>,
  target: (repoId: string) => ForgeTarget | null,
) {
  const branchOf = db.conn.prepare('select default_branch from repos where id = ?').pluck();
  return (resources: readonly { accountId: string; resource: string }[]): Repository[] => {
    const ids = new Set(resources.map(({ resource }) => resource.replace(/^repo:/, '')));
    return [...ids].sort().flatMap((repoId) => {
      const id = RepoIdSchema.safeParse(repoId).data;
      const at = id && target(id);
      if (!at || resources.some(({ accountId }) => accountId !== at.accountId)) return [];
      const { provider, host, path, format } = at;
      return [{ id, provider, host, path, format, branch: branchOf.get(id) as string }];
    });
  };
}
