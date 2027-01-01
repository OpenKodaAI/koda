import type { ForgeStatus, GitProfileView, RepoView } from '@koda/contracts/entities/code';
import {
  isCompatible,
  profileUsage,
  resolveRepoProfile,
  validateProfile,
} from '@koda/contracts/lib/git-profiles';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import type { Handlers } from './shared';

export function profile(ctx: MockContext, id: string) {
  return ctx.state.code.profiles.find((p) => p.id === id) ?? fail('profile.invalid');
}
type ProfileInput = Omit<GitProfileView, 'accountId'> & { accountId?: string | undefined };
function account(ctx: MockContext, p: ProfileInput) {
  return ctx.state.connections.catalogue
    .get(p.provider)
    ?.view.accounts.find((a) => a.id === p.accountId);
}
function view(ctx: MockContext, p: GitProfileView): GitProfileView {
  const { handle: _, integrationId: __, ...row } = p;
  if (p.provider === 'local') return { ...row, accountState: 'local' };
  const a = account(ctx, p);
  if (!a) return { ...row, accountState: 'missing' };
  return {
    ...row,
    handle: a.handle,
    integrationId: p.provider,
    accountState:
      a.status === 'connected' ? 'ok' : a.status === 'expired' ? 'expired' : 'needs-sign-in',
  };
}
export function assigned(ctx: MockContext, repo: RepoView) {
  const { profile } = resolveRepoProfile(ctx.state.code.profiles, repo.gitProfileId, repo.host);
  if (!profile) return;
  if (!isCompatible(profile.provider, repo.host)) fail('git.profile_incompatible');
  return profile;
}
export function forgeStatus(ctx: MockContext, r: RepoView): ForgeStatus {
  if (r.host === 'local') return { state: 'no-account' };
  const { profile } = resolveRepoProfile(ctx.state.code.profiles, r.gitProfileId, r.host);
  const accounts = ctx.state.connections.catalogue.get(r.host)?.view.accounts ?? [];
  const acc = profile?.accountId
    ? accounts.find((a) => a.id === profile.accountId)
    : accounts.find((a) => a.isDefault);
  if (!acc) return { state: 'no-account' };
  const state =
    acc.status === 'connected' ? 'ok' : acc.status === 'expired' ? 'expired' : 'offline';
  return { state, account: { id: acc.id, handle: acc.handle } };
}
function views(ctx: MockContext) {
  return ctx.state.code.profiles.map((p) => view(ctx, p));
}
function assignments(ctx: MockContext) {
  return new Map([...ctx.state.code.repos.values()].map((r) => [r.id, r.gitProfileId] as const));
}
function changed(ctx: MockContext) {
  delete ctx.state.code.undo;
  for (const r of ctx.state.code.repos.values()) ctx.kernel.change('repos', r.id, 'invalidate');
  return ctx.kernel.change('git-profiles', null, 'invalidate');
}
function save(ctx: MockContext, input: ProfileInput) {
  const { accountId, ...fields } = input;
  const record = accountId ? account(ctx, input) : undefined;
  if (accountId && (input.provider === 'local' || !record)) fail('profile.invalid');
  const p: GitProfileView = { ...fields, ...(record ? { accountId: record.id } : {}) };
  const { profiles, repos } = ctx.state.code;
  const others = profiles.filter((row) => row.id !== p.id);
  if (validateProfile(p, others).length || others.length >= 500) fail('profile.invalid');
  if ([...repos.values()].some((r) => r.gitProfileId === p.id && !isCompatible(p.provider, r.host)))
    fail('git.profile_incompatible');
  p.label = p.label.trim();
  p.authorName = p.authorName.trim();
  p.authorEmail = p.authorEmail.trim();
  if (p.signing.kind === 'none') p.signing = { kind: 'none' };
  const idx = profiles.findIndex((row) => row.id === p.id);
  profiles.splice(idx < 0 ? profiles.length : idx, 1, p);
  return result(view(ctx, p), changed(ctx));
}
function promote(ctx: MockContext, id: string) {
  const p = profile(ctx, id);
  for (const row of ctx.state.code.profiles) row.isDefault = row === p;
}
function fingerprint(ctx: MockContext) {
  return JSON.stringify([ctx.state.code.profiles, [...assignments(ctx)]]);
}
export const profileHandlers = {
  'code.listGitProfiles': (_, ctx) => {
    const profiles = views(ctx);
    return {
      profiles,
      usage: profileUsage(
        profiles,
        [...ctx.state.code.repos.values()],
        Object.fromEntries(assignments(ctx)),
      ),
    };
  },
  'code.createGitProfile': ({ idempotencyKey: _, ...fields }, ctx) =>
    save(ctx, {
      ...fields,
      id: ctx.kernel.newId('gpr'),
      accountState: 'local',
      isDefault: ctx.state.code.profiles.length === 0,
    }),
  'code.updateGitProfile': ({ id, patch }, ctx) => {
    const p = { ...profile(ctx, id), ...patch };
    if (p.provider === 'local') delete p.accountId;
    return save(ctx, p);
  },
  'code.setDefaultGitProfile': ({ id }, ctx) => {
    promote(ctx, id);
    return result(views(ctx), changed(ctx));
  },
  'code.removeGitProfile': ({ id, moveTo }, ctx) => {
    const code = ctx.state.code;
    const removed = profile(ctx, id);
    if (moveTo === id) fail('profile.invalid');
    const target = moveTo ? profile(ctx, moveTo) : undefined;
    const moved = [...code.repos.values()].filter((r) => r.gitProfileId === id);
    if (target && moved.some((r) => !isCompatible(target.provider, r.host)))
      fail('git.profile_incompatible');
    const profiles = structuredClone(code.profiles),
      before = assignments(ctx);
    for (const r of moved) {
      if (target) r.gitProfileId = target.id;
      else delete r.gitProfileId;
    }
    code.profiles.splice(code.profiles.indexOf(removed), 1);
    const next = target ?? code.profiles[0];
    if (removed.isDefault && next) promote(ctx, next.id);
    const seq = changed(ctx);
    const token = ctx.kernel.newId('undo').slice(-26);
    code.undo = {
      token,
      until: ctx.kernel.now() + 30000,
      client: ctx.clientId,
      profiles,
      before,
      after: fingerprint(ctx),
    };
    return result(
      { profiles: views(ctx), movedRepoIds: moved.map((r) => r.id), snapshotToken: token },
      seq,
    );
  },
  'code.restoreGitProfiles': ({ snapshotToken }, ctx) => {
    const code = ctx.state.code;
    const undo = code.undo;
    if (
      !undo ||
      undo.token !== snapshotToken ||
      undo.client !== ctx.clientId ||
      ctx.kernel.now() >= undo.until ||
      undo.after !== fingerprint(ctx)
    )
      fail('profile.undo_expired');
    code.profiles.splice(0, code.profiles.length, ...undo.profiles);
    for (const [id, pick] of undo.before) {
      const r = code.repo(id);
      if (pick) r.gitProfileId = pick;
      else delete r.gitProfileId;
    }
    return result(views(ctx), changed(ctx));
  },
} satisfies Handlers;
