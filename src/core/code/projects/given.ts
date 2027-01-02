import type { GitProfileView, RepoView } from '@koda/contracts/entities/code';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { grant, type Catalog } from './catalog';
import { facts } from './discovery';
import type { ProjectsDeps } from './ports';
import { identity } from './profiles';
import { adopt } from './recognise';
import { reconcile } from './reconcile';
import { enrol } from './registry';

/** A checkout that a person trusts, as one computer tells another about it (L24b §5.15, R4907). */
export interface TrustedCheckout {
  folder: string;
  project: string;
  gitConfigHash: string;
  profile?:
    | {
        id: GitProfileView['id'];
        name: string;
        email: string;
        signing: GitProfileView['signing']['kind'];
      }
    | undefined;
}

/** What the desktop says about a checkout. Refused when the person does not trust its project. */
export function trustedCheckout(d: ProjectsDeps, c: Catalog, worktreeId: string): TrustedCheckout {
  const w = c.resolve(worktreeId);
  const row = c.row(w.repoId);
  if (!c.trusted(row) || !row.git_config_hash) throw new KodaError('code.untrusted');
  const profile = identity(d, row.git_profile_id, row.forge);
  return {
    folder: w.root,
    project: w.mainRoot,
    gitConfigHash: row.git_config_hash,
    ...(profile
      ? {
          profile: {
            id: profile.id,
            name: profile.authorName,
            email: profile.authorEmail,
            signing: profile.signing.kind,
          },
        }
      : {}),
  };
}

const saveProfile = (tx: WriteTx, now: number, p: NonNullable<TrustedCheckout['profile']>) =>
  tx.conn
    .prepare(
      `insert into git_profiles (id, label, provider, author_name, author_email, signing_kind,
         created_at, updated_at) values (?, ?, 'local', ?, ?, ?, ?, ?)
       on conflict (id) do update set author_name = excluded.author_name,
         author_email = excluded.author_email, signing_kind = excluded.signing_kind,
         updated_at = excluded.updated_at`,
    )
    .run(p.id, p.name.slice(0, 80) || 'Git', p.name, p.email, p.signing, now, now);

/** The projects of a host with a Core. They are there because the desktop sent work for them. */
export function givenProjects(d: ProjectsDeps, c: Catalog) {
  const known = d.db.conn
    .prepare<[string], RepoView['id']>('select id from repos where path = ? and host_id is null')
    .pluck();

  async function projectAt(root: string) {
    if (
      !d.allowed(root) ||
      (await d.workspace.realpath(root)) !== root ||
      (await d.workspace.lstat(root))?.kind !== 'dir'
    )
      throw new KodaError('code.path_denied');
    return known.get(root) ?? (await enrol(d, c, root, { principal: 'system' })).value.id;
  }

  /** The person approved this configuration at the desktop. Whether it is still there is asked for
   * each run, as for a project of this computer. */
  async function approve(repoId: string, gitConfigHash: string) {
    const row = c.row(repoId);
    if (c.trusted(row) && row.git_config_hash === gitConfigHash) return;
    const prior = d.trust.current(row.path);
    const { configHash } = await d.trust.preview(row.path);
    const next = { ...row, git_config_hash: gitConfigHash, git_review: null };
    await d.trust.sign(
      row.path,
      grant(next),
      'system',
      (tx) => {
        const now = d.clock.now();
        tx.conn
          .prepare(
            `update repos set trust = 'trusted', git_config_hash = ?, git_review = null,
               trusted_at = ?, updated_at = ? where id = ?`,
          )
          .run(gitConfigHash, now, now, repoId);
        c.feed(tx, repoId);
      },
      { configHash, prior },
    );
  }

  return {
    register: ({ folder, project, gitConfigHash, profile }: TrustedCheckout) =>
      // Two runs of one project may come at the same time.
      c.projects.run(project, async () => {
        const repoId = await projectAt(project);
        const actual = await facts(d, project);
        adopt(d, c, repoId, actual);
        await approve(repoId, gitConfigHash);
        d.db.write((tx) => {
          reconcile(d, c, tx, repoId, actual.trees);
          const now = d.clock.now();
          if (profile) saveProfile(tx, now, profile);
          tx.conn
            .prepare('update repos set git_profile_id = ?, updated_at = ? where id = ?')
            .run(profile?.id ?? null, now, repoId);
        });
        const tree = c
          .trees(repoId)
          .find(({ path, state }) => path === folder && state === 'ready');
        if (!tree) throw new KodaError('code.worktree_not_found');
        return { worktreeId: tree.id, repoId };
      }),
  };
}
