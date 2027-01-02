import type { RepoView, WorktreeView } from '@koda/contracts/entities/code';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { change, current, reveal, safePath } from './shared';
import { cleanPanel, type Review } from './state';

export type Named = Pick<RepoView, 'name' | 'host' | 'owner'>;

/** The parts of a forge's address that name a project. */
export function cloneInfo(raw: string): Named {
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    fail('git.url_refused');
  const parts = url.pathname.split('/').filter(Boolean);
  const owner = parts.at(-2),
    name = parts.at(-1)?.replace(/\.git$/, '');
  if (!owner || !name || owner.length > 256 || name.length > 256) fail('git.url_refused');
  const host: RepoView['host'] =
    url.hostname === 'github.com'
      ? 'github'
      : url.hostname === 'gitlab.com'
        ? 'gitlab'
        : url.hostname === 'bitbucket.org'
          ? 'bitbucket'
          : 'local';
  return { owner, name, host };
}

const inside = (files: Place['files']) =>
  files.flatMap(({ name }) => /^([^/]+)\/\.git\//.exec(name)?.[1] ?? []);

function review({ realpath, files, git }: Place): Review {
  const file = git && files.find((f) => f.name === '.koda/worktree.json');
  const contains = git ? [] : [...new Set(inside(files))].sort();
  const row: Review = { realpath, setup: [], archive: [], approved: new Set(), contains };
  if (!file) return row;
  try {
    const config: unknown = JSON.parse(new TextDecoder().decode(file.bytes));
    if (!config || typeof config !== 'object') fail('code.script_not_approved');
    for (const key of ['setup', 'archive'] as const) {
      const commands: unknown = Reflect.get(config, key) ?? [];
      if (
        !Array.isArray(commands) ||
        commands.length > 100 ||
        !commands.every((v) => typeof v === 'string' && v.length <= 4096)
      )
        fail('code.script_not_approved');
      row[key] = commands;
    }
    return row;
  } catch {
    fail('code.script_not_approved');
  }
}

export interface Place {
  hostId: `hst_${string}`;
  realpath: string;
  /** The name of the folder. */
  folder: string;
  files: { name: string; bytes: Uint8Array }[];
  /** False for a folder without a Git repository. */
  git: boolean;
}

/** A new project with one checkout. The same folder of the same computer gives the project it has. */
export function enrol(ctx: MockContext, named: Named, place: Place) {
  const { hostId, realpath, folder, files, git } = place;
  const branch = git ? 'main' : 'HEAD';
  const code = ctx.state.code;
  for (const [id, row] of code.reviews)
    if (row.realpath === realpath && code.repos.get(id)?.hostId === hostId)
      return result(current(ctx, code.repo(id)), ctx.kernel.head);
  if (ctx.state.worktrees.size >= 200) fail('worktree.limit');
  const repoId = ctx.kernel.newId('rep');
  const tree: WorktreeView = {
    id: ctx.kernel.newId('wtr'),
    repoId,
    state: 'ready',
    primary: true,
    name: 'primary',
    displayPath: '…/' + folder,
    added: 0,
    removed: 0,
    branch,
    baseBranch: branch,
    sessionIds: [],
    status: 'idle',
    setupState: 'none',
    keepAfterMerge: false,
  };
  const r: RepoView = {
    ...named,
    id: repoId,
    hostId,
    defaultBranch: branch,
    remoteName: 'origin',
    objectFormat: 'sha1',
    trust: 'untrusted',
    worktrees: [tree],
    ...(git ? {} : { git }),
  };
  const panel = cleanPanel();
  for (const { name: path, bytes } of files) {
    if (/^(?:[^/]+\/)*\.git\//.test(path) || path === '.koda/worktree.json') continue;
    if (!path || path.length > 4096 || path.includes('\0')) fail('code.path_denied');
    safePath(path);
    const binary = bytes.includes(0);
    const lines = binary
      ? []
      : new TextDecoder()
          .decode(bytes.slice(0, 65536))
          .replace(/\n$/, '')
          .split('\n')
          .map((content, n) => ({ kind: 'add' as const, content, newNumber: n + 1 }));
    const stat = { path, added: lines.length, removed: 0, revealOnly: reveal(path, bytes) };
    panel.changes.push({ ...stat, status: 'untracked', staged: false });
    panel.diffs.push({
      ...stat,
      status: 'added',
      language: 'text',
      binary,
      truncated: bytes.length > 65536,
      hunks: binary ? [] : [{ header: '@@ -0,0 +1,' + lines.length + ' @@', lines }],
    });
  }
  code.reviews.set(repoId, review(place));
  code.panels.set(tree.id, panel);
  code.repos.set(repoId, r);
  ctx.state.worktrees.set(tree.id, tree.id);
  return result(r, change(ctx, r.id, tree.id));
}
