import { onTestFinished, vi } from 'vitest';
import type { Kernel } from './types';
import type { GitToolPlan, ProjectGitTools } from '../../code';
import { toolDigest, type DynamicToolDefinition, type DynamicToolSource } from '../../tools';
import { type desktopFixture } from './m4-fixture';
import * as dispatcher from './m5-dispatch';
import * as runners from './runner';
import * as tools from './tools';
import type { AccessDeps } from './m6-native-access-authority';

export async function desktopSource(desktop: ReturnType<typeof desktopFixture>, name: string) {
  const makeRunner = vi.spyOn(runners, 'buildRunner');
  const makeDispatch = vi.spyOn(dispatcher, 'dynamicTools');
  const execute = vi.fn<DynamicToolSource['execute']>();
  const current: { def?: DynamicToolDefinition; accountId: string | null } = { accountId: null };

  const dynamic: DynamicToolSource = {
    lookup: (key) => (key === name ? current.def : undefined),
    list: () => (current.def ? [current.def] : []),
    target: () => ({ serverId: null, accountId: current.accountId, configHash: toolDigest(name) }),
    execute,
  };
  const create = tools.createTools;
  const makeTools = vi
    .spyOn(tools, 'createTools')
    .mockImplementation((k, d) => create(k, { ...d, dynamic }));
  onTestFinished(() => {
    makeTools.mockRestore();
    makeRunner.mockRestore();
    makeDispatch.mockRestore();
  });
  const t = await desktop();
  const call = makeRunner.mock.calls[0];
  const runner = makeRunner.mock.results[0]?.value;
  const policy = makeDispatch.mock.calls[0]?.[0].definitions.policy;
  if (!call || !runner || !policy) throw new Error('missing composition');
  const [k, { m3, storage, secrets, engineRuns }] = call;
  return { t, k, policy, m3, storage, secrets, engineRuns, runner, current, execute };
}

export function projectAccess(
  k: Kernel,
  account: string,
  t: Awaited<ReturnType<typeof desktopSource>>['t'],
  projectFixture?: (k: Kernel) => string,
) {
  const worktree = projectFixture?.(k) ?? null;
  const repoId = worktree
    ? String(t.db.prepare('select repo_id from worktrees where id=?').pluck().get(worktree))
    : '';
  const push = { project: 4, repoId, sha: 'f'.repeat(64), branch: 'feature/topic' };
  const branch = { name: push.branch, protected: false, can_push: true };
  const branchProbe = vi.fn(() => Response.json(branch));
  const performed: string[] = [];
  const target = {
    repoId,
    provider: 'gitlab' as const,
    host: 'gitlab.com',
    path: 'team/app',
    accountId: account,
    handle: 'fixture',
    format: 'sha256' as const,
  };
  const plan: GitToolPlan = {
    target: 'display only',
    binding: 'fixture',
    accountId: account,
    paths: [],
    runsCode: false,
    publish: true,
    push: { repoId, worktreeId: worktree ?? '', branch: push.branch, head: push.sha },
    endpoint: {
      host: target.host,
      port: 443,
      protocol: 'https',
      digest: toolDigest('https://gitlab.com/team/app.git'),
    },
    perform: async (signal, check, retry) => {
      signal.throwIfAborted();
      check();
      performed.push(retry ? 'reconcile' : 'new');
      return 'fixture';
    },
  };
  const prepare = vi.fn<ProjectGitTools['prepare']>(async () => plan);
  const allowHost = vi.fn<ReturnType<AccessDeps['git']>['allowHost']>(() => true);
  const git: AccessDeps['git'] = () => ({
    gitTools: { available: () => true, prepare },
    resolve: () => ({ ...target }),
    allowHost,
  });

  return { git, worktree, push, branch, branchProbe, prepare, allowHost, performed, target, plan };
}
