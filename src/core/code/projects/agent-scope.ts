import { KodaError } from '../../kernel';
import type {
  GitEndpoint,
  GitInvocation,
  GitToolAction,
  GitToolContext,
  GitToolOwner,
  WorkingCopy,
} from '../ports';
import type { Catalog, Repo } from './catalog';
import { grant } from './catalog';
import type { ProjectsDeps } from './ports';
import { checked, commands, hash } from './shared';

export interface AgentCheckout {
  d: ProjectsDeps;
  w: WorkingCopy;
  r: Repo;
  scope: GitToolContext;
  signal: AbortSignal;
  name: string;
  trustedHash: string;
  programs: { commitHooks: boolean; mergeDriver: boolean } | undefined;
  run: ReturnType<typeof commands>;
  check(): void;
}
export interface Operation {
  argv: GitInvocation['argv'];
  target: string;
  paths?: string[];
  options?: Pick<GitInvocation, 'identity' | 'transfer' | 'runHooks' | 'stdin'>;
  evidence?: unknown;
  stage?: { paths: string[]; work: string };
  branch?: string;
  head?: string;
  lease?: string;
  runsCode?: boolean;
  publish?: boolean;
  endpoint?: GitEndpoint;
}

export function selection(d: ProjectsDeps, c: Catalog, owner: GitToolOwner) {
  const entry = d.db.conn
    .prepare(
      `select c.worktree_id as wid, a.name, s.host_id as host from sessions s
 join conversations c on c.id=s.conversation_id
 join agents a on a.id=@agent
 where s.id=@session and s.status='active' and c.kind='session' and c.deleted_at is null
 and (c.active_session_id=s.id or c.active_session_id is null) and c.worktree_id is not null
 and (
  (@run is null and c.lead_agent_id=a.id) or exists (
   select 1 from runs r where r.id=@run and r.session_id=s.id and r.conversation_id=c.id
   and r.agent_id=a.id and r.host_id is s.host_id and r.instruction_source in ('agent','owner')
   and r.status not in ('completed','failed','cancelled')
  )
 )`,
    )
    .get({ agent: owner.agentId, session: owner.sessionId, run: owner.runId ?? null }) as
    { wid: string; name: string; host: string | null } | undefined;
  if (!entry) throw new KodaError('tool.unavailable');
  const t = c.tree(entry.wid);
  const r = c.row(t.repo_id);
  if (t.state !== 'ready' || r.host_id !== entry.host)
    throw new KodaError('code.worktree_not_found');
  if (!c.trusted(r)) throw new KodaError('code.untrusted');
  if (!r.git) throw new KodaError('git.not_a_repository');
  return { t, r, name: entry.name };
}
function operands(d: ProjectsDeps, root: string, action: GitToolAction) {
  const git = d.git;
  if ('remote' in action && action.remote !== undefined) git.validate(action.remote, 'remote');
  if ('branch' in action && action.branch !== undefined) git.validate(action.branch, 'branch');
  if ('name' in action) git.validate(action.name, 'branch');
  if ('path' in action && action.path !== undefined) checked(d, root, action.path);
  if (action.kind === 'branch' && action.from !== undefined) git.validate(action.from, 'ref');
  if (action.kind === 'show') git.validate(action.rev, 'ref');
}

function validateCommit(
  d: ProjectsDeps,
  root: string,
  action: Extract<GitToolAction, { kind: 'commit' }>,
) {
  if (!action.message.trim() || action.message.includes('\0'))
    throw new KodaError('git.empty_message');
  if (action.paths && (!action.paths.length || action.all))
    throw new KodaError('rpc.invalid_input');
  for (const path of action.paths ?? []) checked(d, root, path);
}

function authority(d: ProjectsDeps, c: Catalog, scope: GitToolContext, action: GitToolAction) {
  const { t, r, name } = selection(d, c, scope);
  if (action.kind === 'push' && t.origin_pull_head === 'fork' && (!action.remote || !action.branch))
    throw new KodaError('git.pr_from_fork');
  const w = c.resolve(t.id);
  if (scope.root !== w.root || scope.hostId !== w.hostId) throw new KodaError('code.path_denied');
  const fingerprint = hash([
    grant(r),
    r.git_profile_id,
    r.remote_name,
    r.default_branch,
    r.forge,
    r.forge_base_url,
    r.name,
    r.owner,
    w,
    t.origin_pull_head,
    name,
  ]);
  return { w, r, name, fingerprint };
}

export async function checkout(
  d: ProjectsDeps,
  c: Catalog,
  action: GitToolAction,
  scope: GitToolContext,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (action.kind === 'commit') validateCommit(d, scope.root, action);
  else operands(d, scope.root, action);
  const { w, r, name, fingerprint } = authority(d, c, scope, action);
  function check() {
    signal.throwIfAborted();
    if (fingerprint !== authority(d, c, scope, action).fingerprint)
      throw new KodaError('code.hash_stale');
  }
  const { gitConfigHash: trustedHash, programs } = await c.reviewed(w, signal);
  check();
  return {
    w,
    r,
    name,
    fingerprint,
    d,
    signal,
    scope,
    run: commands(d, w.root, signal),
    check,
    programs,
    trustedHash,
  };
}
