import { vi } from 'vitest';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { ProjectGitTools } from '../code';
import type { IntegrationGrantView } from '@koda/contracts/entities/integrations';
import type { setup } from './fixture';
import { sha } from './fixture';
import type { ForgeAction } from './agent-ports';

type Fixture = ReturnType<ReturnType<typeof setup>>;
export function agentFixture(f: Fixture) {
  const { target: t, agentId } = f;
  const worktreeId = f.ids.next('wtr');
  const grant: IntegrationGrantView = {
    agentId: idSchema('agt').parse(agentId),
    access: 'write',
    askFirst: false,
    replyInPlace: false,
  };
  const enabled = new Set([
    'repo:read',
    'actions:write',
    'pr:write',
    'pr:merge',
    'issues:write',
    'read_repository',
    'api',
    'read',
    'write',
  ]);
  const members = [agentId];
  const current = { branch: 'topic', headSha: sha, binding: sha };
  f.db.write(({ conn }) => {
    conn
      .prepare(
        `insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,base_url,connected_at) values(?,?,?,'test',?,'token',?,1)`,
      )
      .run(
        t.accountId,
        t.provider,
        t.userId ?? '1',
        t.handle,
        t.host.includes(':') ? 'https://' + t.host : null,
      );
    conn
      .prepare(
        `insert into worktrees(id,repo_id,path,branch,name,base_branch,state,created_at,updated_at) values(?,?,'/project','topic','topic','main','ready',0,0)`,
      )
      .run(worktreeId, t.repoId);
  });
  const git: ProjectGitTools = {
    available: () => true,
    prepare: vi.fn(),
    forge: () => ({ repoId: f.repoId, worktreeId }),
    prepareForge: async () => ({ repoId: f.repoId, worktreeId, ...current, check: () => {} }),
  };
  const agent = f.agentTools(git, {
    grant: () => grant,
    membership: () => ({ agentIds: members }),
    scopeEnabled: (_id, name) => enabled.has(name),
  });
  const ctx = {
    agentId,
    runId: f.ids.next('run'),
    sessionId: f.ids.next('ses'),
    stepId: f.ids.next('stp'),
    root: '/project',
    hostId: null,
  };
  const signal = new AbortController().signal;
  const plan = (action: ForgeAction) => agent.prepare(action, ctx, signal);
  const run = async (action: ForgeAction) => (await plan(action)).perform(signal, () => {}, false);
  return { ...f, grant, enabled, current, members, agent, ctx, worktreeId, signal, plan, run };
}
