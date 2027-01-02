import type { RepoView, WorktreeView } from '@koda/contracts/entities/code';
import { sourceControlByWorktree, terminalsByWorktree } from '../../../mocks/code';
import { gitProfiles } from '../../../mocks/git-profiles';
import { repos } from '../../../mocks/workspace';
import { fixtureId } from '../kernel';
import { seedForge } from '../forge/seed';
import { slug } from './shared';
import type { MockCode } from './state';

export function fixtureSha(short: string) {
  return short.padEnd(40, '0');
}
function panel(state: MockCode, key: string, tree: WorktreeView) {
  const row = sourceControlByWorktree[key];
  state.panels.set(tree.id, {
    changes: structuredClone(row?.changes ?? []),
    diffs: structuredClone(row?.diffs ?? []),
    committed: new Set(),
    commits: row?.recentCommits.map((c) => ({ ...c, sha: fixtureSha(c.sha) })) ?? [],
    stashes: [],
    ahead: row?.ahead ?? 0,
    behind: key === 'wt-handoff' ? 0 : (row?.behind ?? 0),
    pushed: key !== 'wt-handoff' && !row?.ahead,
  });
  for (const n of row?.notes ?? []) {
    if (!n.path || !n.line || n.author.kind === 'bot') continue;
    const id = fixtureId('rvn', n.id);
    state.notes.set(id, {
      id,
      scope: tree.id,
      path: n.path,
      line: n.line,
      side: 'new',
      at: n.at,
      body: n.body,
      sentToAgent: false,
      author: {
        name: n.author.name,
        kind: n.author.kind,
        ...(n.author.agentId ? { agentId: fixtureId('agt', n.author.agentId) } : {}),
      },
    });
  }
  for (const t of terminalsByWorktree[key] ?? []) {
    const data = t.lines.map((line) => line.text).join('\r\n') + '\r\n';
    state.terminals.seed(
      {
        id: fixtureId('trm', t.id),
        repoId: tree.repoId,
        worktreeId: tree.id,
        title: t.title,
        cwd: t.cwd,
        shell: 'zsh',
        kind: 'user',
        state: t.running ? 'running' : 'exited',
        exitCode: null,
        cols: 100,
        rows: 30,
      },
      data,
    );
  }
}
function project(state: MockCode, r: (typeof repos)[number]) {
  const id = fixtureId('rep', r.id);
  const row: RepoView = {
    id,
    owner: r.owner,
    name: r.name,
    host: r.host,
    hostId: r.hostId === 'local' ? 'hst_local' : fixtureId('hst', r.hostId),
    defaultBranch: r.defaultBranch,
    remoteName: 'origin',
    objectFormat: 'sha1',
    trust: 'trusted',
    worktrees: [],
    ...(r.gitProfileId ? { gitProfileId: fixtureId('gpr', r.gitProfileId) } : {}),
  };
  const primary = r.worktrees.find((t) => t.primary) ?? r.worktrees[0];
  for (const t of r.worktrees) {
    const name = slug(t.name);
    const tree: WorktreeView = {
      ...t,
      repoId: id,
      id: fixtureId('wtr', t.id),
      name,
      displayPath: '…/' + (primary === t ? r.name : name),
      primary: primary === t,
      sessionIds: [],
      state: 'ready',
      setupState: 'none',
      keepAfterMerge: false,
    };
    row.worktrees.push(tree);
    panel(state, t.id, tree);
  }
  state.repos.set(id, row);
  state.reviews.set(id, {
    realpath: '/mock/' + r.owner + '/' + r.name,
    setup: ['pnpm install --offline'],
    archive: ['pnpm clean'],
    approved: new Set(),
    contains: [],
  });
}
export function seedProjects(state: MockCode, demo: boolean) {
  if (!demo) return;
  for (const profile of gitProfiles) {
    const { id, accountId, integrationId: _, ...fields } = profile;
    state.profiles.push({
      ...structuredClone(fields),
      id: fixtureId('gpr', id),
      ...(accountId ? { accountId: fixtureId('acc', accountId) } : {}),
      accountState: 'missing',
    });
  }
  for (const repo of repos) project(state, repo);
  seedForge(state);
}
