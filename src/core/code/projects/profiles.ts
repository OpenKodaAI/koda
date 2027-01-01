import {
  GitProfileSchema,
  type GitProfileView,
  type RepoView,
} from '@koda/contracts/entities/code';
import {
  isCompatible,
  profileUsage,
  resolveRepoProfile,
  validateProfile,
} from '@koda/contracts/lib/git-profiles';
import type { GitProfile } from '@koda/contracts/views';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { ProjectService } from '../ports';
import type { ProjectsDeps } from './ports';
import { hash } from './shared';
import { writeSelection } from './retention';

type Methods =
  | 'listGitProfiles'
  | 'createGitProfile'
  | 'updateGitProfile'
  | 'setDefaultGitProfile'
  | 'removeGitProfile'
  | 'restoreGitProfiles';
type Assignment = { id: RepoView['id']; host: RepoView['host']; profile: string | null };
function assignments(d: ProjectsDeps) {
  return d.db.conn
    .prepare('select id,forge as host,git_profile_id as profile from repos order by id')
    .all() as Assignment[];
}
function list(d: ProjectsDeps) {
  const rows = d.db.conn
    .prepare('select * from git_profiles order by created_at,id')
    .all() as Record<string, string | null>[];
  return rows.map((r) => {
    const account = r.integration_account_id ? d.account(r.integration_account_id) : undefined;
    return GitProfileSchema.parse({
      id: r.id,
      label: r.label,
      authorName: r.author_name,
      authorEmail: r.author_email,
      provider: r.provider,
      isDefault: Boolean(r.is_default),
      signing: { kind: r.signing_kind, ...(r.signing_key ? { key: r.signing_key } : {}) },
      ...(r.integration_account_id ? { accountId: r.integration_account_id } : {}),
      accountState: r.provider === 'local' ? 'local' : 'missing',
      ...(account?.provider === r.provider
        ? {
            handle: account?.handle,
            integrationId: account?.integrationId,
            accountState: account?.accountState,
          }
        : {}),
    });
  });
}
function model(p: GitProfileView): GitProfile {
  return {
    id: p.id,
    isDefault: p.isDefault,
    provider: p.provider,
    label: p.label,
    authorName: p.authorName,
    authorEmail: p.authorEmail,
    signing: { kind: p.signing.kind, ...(p.signing.key ? { key: p.signing.key } : {}) },
    ...(p.accountId ? { accountId: p.accountId } : {}),
  };
}
function requireProfile(all: GitProfileView[], id: string) {
  const p = all.find((p) => p.id === id);
  if (!p) throw new KodaError('profile.invalid');
  return p;
}
export function identity(d: ProjectsDeps, id: string | null, host: RepoView['host']) {
  const all = list(d);
  const pick =
    id ?? (d.given ? undefined : resolveRepoProfile(all.map(model), null, host).profile?.id);
  if (!pick) return;
  const p = requireProfile(all, pick);
  if (!isCompatible(p.provider, host)) throw new KodaError('git.profile_incompatible');
  return p;
}
function save(d: ProjectsDeps, p: GitProfileView) {
  const issues = validateProfile(
    model(p),
    list(d).filter((v) => v.id !== p.id),
  );
  if (p.accountId && (p.provider === 'local' || d.account(p.accountId)?.provider !== p.provider))
    issues.push('account');
  if (issues.length)
    throw new KodaError('profile.invalid', { params: { issues: issues.join(',') } });
  if (assignments(d).some((a) => a.profile === p.id && !isCompatible(p.provider, a.host)))
    throw new KodaError('git.profile_incompatible');
  const now = d.clock.now();
  d.db.conn
    .prepare(
      `insert into git_profiles(id,label,provider,integration_account_id,author_name,author_email,signing_kind,signing_key,is_default,created_at,updated_at)
values(?,?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set label=excluded.label,provider=excluded.provider,integration_account_id=excluded.integration_account_id,author_name=excluded.author_name,author_email=excluded.author_email,signing_kind=excluded.signing_kind,signing_key=excluded.signing_key,updated_at=excluded.updated_at`,
    )
    .run(
      p.id,
      p.label.trim(),
      p.provider,
      p.accountId ?? null,
      p.authorName.trim(),
      p.authorEmail.trim(),
      p.signing.kind,
      p.signing.kind === 'none' ? null : p.signing.key,
      Number(p.isDefault),
      now,
      now,
    );
  return requireProfile(list(d), p.id);
}
export function profiles(d: ProjectsDeps): Pick<ProjectService, Methods> {
  let undo:
    | {
        token: string;
        expires: number;
        removed: GitProfileView;
        moved: string[];
        after: string;
        client: string;
      }
    | undefined;
  function changed(tx: WriteTx) {
    const seq = d.feed.append(tx, [
      { topic: 'git-profiles', entityId: null, op: 'invalidate' },
      ...assignments(d).map(({ id }) => ({
        topic: 'repos',
        entityId: id,
        op: 'invalidate' as const,
      })),
    ]);
    tx.afterCommit(() => {
      undo = undefined;
    });
    return seq;
  }
  const fingerprint = () => hash([list(d).map(model), assignments(d)]);
  function promote(tx: WriteTx, id: string) {
    tx.conn.prepare('update git_profiles set is_default=0 where is_default=1').run();
    if (!tx.conn.prepare('update git_profiles set is_default=1 where id=?').run(id).changes)
      throw new KodaError('profile.invalid');
  }
  return {
    listGitProfiles() {
      const profiles = list(d),
        repos = assignments(d);
      return {
        profiles,
        usage: profileUsage(
          profiles.map(model),
          repos,
          Object.fromEntries(repos.map((a) => [a.id, a.profile])),
        ),
      };
    },
    createGitProfile({ idempotencyKey: _, ...input }) {
      return writeSelection(d, (tx) => {
        const count = list(d).length;
        if (count >= 500) throw new KodaError('profile.invalid');
        return {
          value: save(
            d,
            GitProfileSchema.parse({
              ...input,
              id: d.ids.next('gpr'),
              isDefault: !count,
              accountState: 'local',
            }),
          ),
          changeSeq: changed(tx),
        };
      });
    },
    updateGitProfile({ id, patch }) {
      return writeSelection(d, (tx) => {
        const old = requireProfile(list(d), id);
        const value = { ...old, ...patch };
        if (value.provider === 'local') delete value.accountId;
        return { value: save(d, GitProfileSchema.parse(value)), changeSeq: changed(tx) };
      });
    },
    setDefaultGitProfile({ id }) {
      return writeSelection(d, (tx) => {
        promote(tx, id);
        return { value: list(d), changeSeq: changed(tx) };
      });
    },
    removeGitProfile({ id, moveTo }, { clientId }) {
      return writeSelection(d, (tx) => {
        const all = list(d),
          removed = requireProfile(all, id);
        if (moveTo === id) throw new KodaError('profile.invalid');
        const moved = assignments(d).filter((a) => a.profile === id);
        if (moveTo) {
          const target = requireProfile(all, moveTo);
          if (moved.some((a) => !isCompatible(target.provider, a.host)))
            throw new KodaError('git.profile_incompatible');
        }
        tx.conn
          .prepare('update repos set git_profile_id=? where git_profile_id=?')
          .run(moveTo ?? null, id);
        tx.conn.prepare('delete from git_profiles where id=?').run(id);
        const next = moveTo ?? list(d)[0]?.id;
        if (removed.isDefault && next) promote(tx, next);
        const snapshotToken = d.ids.ulid(),
          movedRepoIds = moved.map((a) => a.id);
        const changeSeq = changed(tx);
        const snapshot = {
          token: snapshotToken,
          moved: movedRepoIds,
          removed,
          after: fingerprint(),
          expires: d.clock.now() + 30000,
          client: clientId,
        };
        tx.afterCommit(() => {
          undo = snapshot;
        });
        return { value: { profiles: list(d), snapshotToken, movedRepoIds }, changeSeq };
      });
    },
    restoreGitProfiles({ snapshotToken }, { clientId }) {
      return writeSelection(d, (tx) => {
        if (
          !undo ||
          undo.client !== clientId ||
          undo.token !== snapshotToken ||
          undo.expires <= d.clock.now() ||
          undo.after !== fingerprint()
        )
          throw new KodaError('profile.undo_expired');
        if (undo.removed.isDefault)
          tx.conn.prepare('update git_profiles set is_default=0 where is_default=1').run();
        save(d, undo.removed);
        for (const id of undo.moved)
          tx.conn.prepare('update repos set git_profile_id=? where id=?').run(undo.removed.id, id);
        return { value: list(d), changeSeq: changed(tx) };
      });
    },
  };
}
