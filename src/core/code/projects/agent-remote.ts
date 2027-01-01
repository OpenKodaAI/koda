import { KodaError } from '../../kernel';
import type { GitEndpoint, GitInvocation, GitToolAction } from '../ports';
import type { AgentCheckout, Operation } from './agent-scope';
import { branchOf } from './agent-local';
import { checkPush } from './push-result';
import { resolveRef, transfer } from './start';

type RemoteAction = Extract<GitToolAction, { kind: 'fetch' | 'pull' | 'push' }>;
type Transfer = NonNullable<GitInvocation['transfer']>;

async function protection(a: AgentCheckout, endpoint: GitEndpoint, remote: string, branch: string) {
  a.check();
  if (branch === a.r.default_branch) return true;
  // The cached project observation is meaningless for another push repository.
  if (remote !== a.r.remote_name || endpoint.separatePushUrl || !a.scope.allowHost(endpoint))
    return;
  // Reads only the verified local cache. A failed or expired lookup cannot lower risk.
  const protectedBranch = await a.d
    .protectedBranch?.({
      repoId: a.r.id,
      worktreeId: a.w.worktreeId,
      remote,
      branch,
      signal: a.signal,
    })
    .catch(() => undefined);
  a.check();
  return protectedBranch;
}
async function pushPlan(
  a: AgentCheckout,
  action: Extract<RemoteAction, { kind: 'push' }>,
  endpoint: GitEndpoint,
  t: Transfer,
  branch: string,
): Promise<Operation> {
  const { remote } = t;
  const protectedBranch = await protection(a, endpoint, remote, branch);
  if (action.force && protectedBranch) throw new KodaError('git.protected_branch');
  const lease = action.force
    ? await resolveRef(a.d, a.w, 'refs/remotes/' + remote + '/' + branch, a.signal)
    : undefined;
  const head = await resolveRef(a.d, a.w, 'HEAD', a.signal);
  const ref = 'refs/heads/' + branch;
  return {
    argv: [
      'push',
      '--porcelain',
      '--no-recurse-submodules',
      ...(action.setUpstream ? ['--set-upstream'] : []),
      ...(lease ? ['--force-with-lease=' + ref + ':' + lease] : []),
      '--end-of-options',
      remote,
      'HEAD:' + ref,
    ],
    target: 'git push ' + remote + ' ' + head + ':' + ref + (lease ? ' (lease ' + lease + ')' : ''),
    branch,
    head,
    endpoint,
    publish: protectedBranch !== false,
    ...(lease ? { lease } : {}),
    options: { transfer: t },
  };
}

export async function remotePlan(a: AgentCheckout, action: RemoteAction): Promise<Operation> {
  const { d, w, r, signal, trustedHash } = a;
  const remote = action.remote ?? r.remote_name;
  d.git.validate(remote, 'remote');
  const direction = action.kind === 'push' ? 'push' : 'fetch';
  const t: Transfer =
    remote === r.remote_name ? transfer(d, r, direction) : { repoId: r.id, remote, direction };
  if (!d.git.endpoint) throw new KodaError('git.url_refused');
  const endpoint = await d.git.endpoint({ cwd: w.root, signal, trustedHash, transfer: t });
  const common = { endpoint, options: { transfer: t } };
  if (action.kind === 'fetch')
    return {
      ...common,
      argv: ['fetch', '--no-recurse-submodules', '--end-of-options', remote],
      target: 'git fetch ' + remote,
    };
  const branch = action.branch ?? (await branchOf(a));
  d.git.validate(branch, 'branch');
  if (action.kind === 'push') return pushPlan(a, action, endpoint, t, branch);
  if (!a.programs) throw new KodaError('code.untrusted');
  return {
    ...common,
    branch,
    argv: [
      'pull',
      '--ff-only',
      '--no-recurse-submodules',
      '--end-of-options',
      remote,
      'refs/heads/' + branch,
    ],
    target: 'git pull ' + remote + ' ' + branch,
    runsCode: a.programs.mergeDriver,
  };
}

type Agent = NonNullable<GitInvocation['agent']>;
export function remoteTip(
  a: Pick<AgentCheckout, 'd' | 'w'>,
  data: string,
  ref: string,
  error: 'run.outcome_unknown' | 'git.not_pushed',
) {
  const [sha, actual, ...extra] = data.replace(/\r?\n$/, '').split('\t');
  if (!sha || extra.length || actual !== ref) throw new KodaError(error);
  try {
    a.d.git.oid(sha, a.w.format);
  } catch {
    throw new KodaError(error);
  }
  return sha;
}
async function reconcile(a: AgentCheckout, op: Operation, agent: Agent, t: Transfer) {
  const ref = 'refs/heads/' + op.branch;
  const { data } = await a
    .run(['ls-remote', '--refs', '--end-of-options', t.remote, ref], {
      agent,
      transfer: t,
      trustedHash: a.trustedHash,
    })
    .catch(() => {
      throw new KodaError('run.outcome_unknown');
    });
  if (!data && !op.lease) return false;
  const sha = remoteTip(a, data, ref, 'run.outcome_unknown');
  if (sha === op.head) return true;
  if (op.lease && sha !== op.lease) throw new KodaError('git.rejected_non_fast_forward');
  return false;
}

export async function push(a: AgentCheckout, op: Operation, agent: Agent, retry: boolean) {
  const t = op.options?.transfer;
  if (!t || !op.branch || !op.head) throw new KodaError('git.invalid_ref');
  if (retry && (await reconcile(a, op, agent, t))) return;
  if ((await resolveRef(a.d, a.w, 'HEAD', a.signal)) !== op.head)
    throw new KodaError('code.hash_stale');
  let sent = false;
  const result = await a
    .run(op.argv, {
      trustedHash: a.trustedHash,
      transfer: t,
      acceptExit: [0, 1],
      agent: {
        ...agent,
        pushHead: op.head,
        dispatched() {
          sent = true;
        },
      },
    })
    .catch((error: unknown) => {
      if (sent) throw new KodaError('run.outcome_unknown');
      throw error;
    });
  checkPush(result);
}
