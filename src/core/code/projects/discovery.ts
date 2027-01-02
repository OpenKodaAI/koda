import { basename } from 'node:path';
import * as z from 'zod';
import type { RepoView } from '@koda/contracts/entities/code';
import type { ProjectService } from '../ports';
import { KodaError } from '../../kernel';
import { gitIn, NO_BRANCH } from './plain';
import type { ProjectsDeps } from './ports';
import { commands, pathsOf } from './shared';

export function slug(name: string) {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}
export function remoteInfo(d: ProjectsDeps, raw: string) {
  const normalized = raw.replace(/^git@([\w.-]+):/, 'ssh://git@$1/');
  if (!URL.canParse(normalized)) return;
  const url = new URL(normalized);
  if (
    !['ssh:', 'https:'].includes(url.protocol) ||
    url.password ||
    (url.username && url.username !== 'git') ||
    url.search ||
    url.hash
  )
    return;
  const name = url.pathname.replace(/^\/|\.git\/?$|\/$/g, '');
  const parts = name.split('/');
  if (parts.length < 2 || parts.some((p) => !p || !/^[-\w.]+$/.test(p))) return;
  const forge: RepoView['host'] =
    url.hostname === 'github.com'
      ? 'github'
      : url.hostname === 'gitlab.com'
        ? 'gitlab'
        : url.hostname === 'bitbucket.org'
          ? 'bitbucket'
          : (d.provider(url.host) ?? 'local');
  return {
    forge,
    project: name,
    base: 'https://' + (url.protocol === 'ssh:' ? url.hostname : url.host),
    owner: parts.slice(0, -1).join('/'),
    name: parts.at(-1),
  };
}
export async function location(
  d: ProjectsDeps,
  input: Parameters<ProjectService['addProject']>[0],
  clientId: string,
  signal?: AbortSignal,
) {
  if (d.hostId !== undefined) {
    // A folder dialog shows this computer, so its answer names nothing on a host.
    if (!('path' in input)) throw new KodaError('code.path_denied', { params: { reason: 'host' } });
    const path = d.place?.(d.hostId).expand(input.path) ?? '';
    const root = await d.workspace.realpath(path);
    if (!d.allowed(root) || (await d.workspace.lstat(root))?.kind !== 'dir')
      throw new KodaError('code.path_denied');
    return root;
  }
  const token = 'path' in input ? input.path : input.into;
  // A path that somebody typed is only for a host. Here a person chooses in a dialog.
  if (/^(?:[/~]|[A-Za-z]:)/.test(token)) throw new KodaError('code.path_denied');
  const grant = d.grants.redeem(token, clientId);
  const root = await d.workspace.realpath(grant.path);
  if (
    grant.kind !== 'directory' ||
    root !== grant.path ||
    !d.allowed(root) ||
    (await d.workspace.lstat(root))?.kind !== 'dir'
  )
    throw new KodaError('code.path_denied');
  if ('path' in input) return root;
  const name = cloneName(d, input.cloneUrl);
  return clone(d, { url: input.cloneUrl, root, name }, signal);
}
/** Refuses an address before anything starts, on this computer or on a host (L20 §5.1). */
export function cloneName(d: ProjectsDeps, url: string) {
  d.git.validate(url, 'url');
  const name = basename(url).replace(/\.git$/, '');
  if (!/^[\w-][\w.-]{0,254}$/.test(name)) throw new KodaError('git.url_refused');
  return name;
}
export async function clone(
  d: ProjectsDeps,
  { url, root, name, accountId }: { url: string; root: string; name: string; accountId?: string },
  signal?: AbortSignal,
) {
  const target = pathsOf(d).join(root, name);
  if (!d.allowed(target) || (await d.workspace.lstat(target)))
    throw new KodaError('code.path_denied');
  await commands(
    d,
    root,
    signal,
  )(['clone', '--template=', '--no-recurse-submodules', '--end-of-options', url, target], {
    timeoutMs: 1800000,
    transfer: { remote: url, direction: 'clone', ...(accountId ? { accountId } : {}) },
  });
  return target;
}
async function discovery(d: ProjectsDeps, root: string, signal?: AbortSignal) {
  const { join, resolve } = pathsOf(d);
  const run = commands(d, root, signal);
  const repo = await run(['rev-parse', '--show-toplevel', '--show-object-format']);
  const [path, fmt] = repo.text.split(/\r?\n/);
  const format = z.enum(['sha1', 'sha256']).safeParse(fmt);
  if (
    !path ||
    resolve(path) !== root ||
    !format.success ||
    (await d.workspace.lstat(join(root, '.git')))?.kind !== 'dir'
  )
    throw new KodaError('git.not_a_repository');
  const remote = await run(['remote', 'get-url', '--end-of-options', 'origin'], {
    acceptExit: [0, 2, 128],
  });
  const info = remote.exitCode ? undefined : remoteInfo(d, remote.text);
  const base = await run(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], {
    acceptExit: [0, 1, 128],
  });
  return {
    info,
    format: format.data,
    base: base.exitCode ? undefined : base.text.replace(/^origin\//, ''),
  };
}
export async function listed(d: ProjectsDeps, root: string, signal?: AbortSignal) {
  const { resolve } = pathsOf(d);
  const out = await commands(d, root, signal)(['worktree', 'list', '--porcelain', '-z']);
  const trees = [];
  for (const chunk of out.data.split('\0\0').filter(Boolean)) {
    const lines = chunk.split('\0'),
      path = lines[0]?.slice(9);
    if (!path || !lines[0]?.startsWith('worktree ')) throw new KodaError('git.not_a_repository');
    const branch = lines.find((v) => v.startsWith('branch refs/heads/'))?.slice(18) ?? 'HEAD';
    const full = resolve(path);
    if (
      !d.allowed(full) ||
      (await d.workspace.realpath(full)) !== full ||
      !(await d.workspace.lstat(full))
    )
      continue;
    const head = lines.find((v) => v.startsWith('HEAD '))?.slice(5);
    trees.push({ path: full, branch, head });
  }
  if (trees[0]?.path !== root) throw new KodaError('git.not_a_repository');
  return trees;
}

/** A folder without a repository is one place, on no branch. */
export const alone = (path: string): Awaited<ReturnType<typeof listed>> => [
  { path, branch: NO_BRANCH, head: undefined },
];
/** What the folder of a project says about Git now. */
export async function facts(d: ProjectsDeps, root: string, signal?: AbortSignal) {
  const found = await gitIn(d, root);
  // Git follows such a `.git` to another place, which the review of this folder would not show.
  if (found === 'other') throw new KodaError('git.not_a_repository');
  if (found !== 'repository') {
    const trees = alone(root);
    return { git: 0, info: undefined, format: 'sha1', base: NO_BRANCH, trees } as const;
  }
  const { format, info, base } = await discovery(d, root, signal);
  const trees = await listed(d, root, signal);
  return { git: 1, info, format, base: base ?? trees[0]?.branch ?? NO_BRANCH, trees } as const;
}
export type Facts = Awaited<ReturnType<typeof facts>>;
/** The columns that follow the folder. A project without a remote has the name of its folder. */
export const columns = (
  d: ProjectsDeps,
  root: string,
  { git, info, format, base }: Facts,
  kept?: { name: string; owner: string },
) => ({
  git,
  format,
  base,
  name: info?.name ?? kept?.name ?? pathsOf(d).basename(root),
  owner: info?.owner ?? kept?.owner ?? 'local',
  forge: info?.forge ?? 'local',
  forgeBase: info?.base ?? null,
  forgeProject: info?.project ?? null,
});
