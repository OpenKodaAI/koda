import { idSchema } from '@koda/contracts/schemas/ids';
import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import type { GitInvocation, GitToolAction, GitToolContext, ProjectGitTools } from '../ports';
import { absolute, branchOf, localPlan } from './agent-local';
import { filesState } from './agent-state';
import { push, remotePlan } from './agent-remote';
import { checkout, selection, type AgentCheckout, type Operation } from './agent-scope';
import type { Catalog } from './catalog';
import type { ProjectsDeps } from './ports';
import { hash, paths } from './shared';
import { resolveRef } from './start';

const reading = new Set(['status', 'diff', 'show', 'log']);
async function operation(a: AgentCheckout, action: GitToolAction) {
  if (action.kind === 'fetch' || action.kind === 'push' || action.kind === 'pull')
    return remotePlan(a, action);
  return localPlan(a, action);
}

// An empty repository has no HEAD yet.
async function headState(a: AgentCheckout) {
  const result = await a.run(['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD'], {
    acceptExit: [0, 1],
  });
  return result.text;
}

async function plan(
  d: ProjectsDeps,
  c: Catalog,
  action: GitToolAction,
  scope: GitToolContext,
  signal: AbortSignal,
) {
  const a = await checkout(d, c, action, scope, signal);
  const op = await operation(a, action);
  const paths = absolute(a, op);
  const read = reading.has(action.kind);
  const state = read ? undefined : await headState(a);
  // Two branches may point at the same object but have different upstreams.
  const source = read || action.kind === 'commit' ? undefined : await branchOf(a);
  a.check();
  return {
    a,
    op,
    read,
    paths,
    state,
    binding: hash([
      scope.runId,
      scope.sessionId,
      scope.agentId,
      action,
      a.fingerprint,
      op,
      source,
      state,
    ]),
  };
}

function publish(a: AgentCheckout, c: Catalog, op: Operation, headSha: string) {
  const { d, w, r, scope } = a;
  const branch = op.branch;
  if (!branch) throw new KodaError('git.invalid_ref');
  const source = `agent:${scope.agentId}` as const;
  d.db.write((tx) => {
    const data = {
      repoId: r.id,
      worktreeId: c.tree(w.worktreeId).id,
      branch,
      headSha: d.git.oid(headSha, w.format),
      createdByKoda: true,
    };
    if (op.argv[0] === 'branch') {
      publishEvent(d, tx, 'git.branch_created', source, {
        ...data,
        agentId: idSchema('agt').parse(scope.agentId),
        dedupKey: r.id + ':branch:' + branch + ':' + headSha,
      });
    } else
      publishEvent(d, tx, op.argv[0] === 'push' ? 'branch.pushed' : 'commit.created', source, data);
  });
}
function refresh(a: AgentCheckout, c: Catalog, op: Operation, success: boolean) {
  const { d, w, r } = a;
  d.db.write((tx) => {
    if (success && op.argv[0] === 'switch')
      tx.conn
        .prepare('update worktrees set branch=?, updated_at=? where id=?')
        .run(op.branch, d.clock.now(), w.worktreeId);
    if (success && (op.argv[0] === 'pull' || op.argv[0] === 'fetch'))
      tx.conn.prepare('update repos set last_fetch_at=? where id=?').run(d.clock.now(), r.id);
    c.feed(tx, r.id, w.worktreeId);
  });
  if (success && op.argv[0] === 'push') d.forge.refresh(r.id);
}
type PreparedGit = Awaited<ReturnType<typeof plan>>;

async function stageSelection(
  { a, op, state }: PreparedGit,
  stage: NonNullable<Operation['stage']>,
  agent: NonNullable<GitInvocation['agent']>,
) {
  const { paths: selected, work } = stage;
  await a.run(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], {
    agent: { ...agent, execute: false },
    trustedHash: a.trustedHash,
    ...paths(selected),
  });
  // commit --only opens the worktree files again. An editor can save during add.
  agent.check();
  if (
    (await filesState(a, selected)) !== work ||
    (await branchOf(a)) !== op.branch ||
    (await headState(a)) !== state
  )
    throw new KodaError('code.hash_stale');
}

async function execute(fresh: PreparedGit, c: Catalog, check: () => void, retry: boolean) {
  const { a, op } = fresh;
  const { scope, trustedHash, run } = a;
  const agent: NonNullable<GitInvocation['agent']> = {
    runId: scope.runId,
    stepId: scope.stepId,
    execute: !!op.runsCode,
    ...(op.endpoint ? { target: op.endpoint } : {}),
    check() {
      a.check();
      check();
      if (op.endpoint && !scope.allowHost(op.endpoint)) throw new KodaError('guardrail.denied');
    },
  };
  agent.check();
  if (op.argv[0] === 'push') {
    await push(a, op, agent, retry);
    publish(a, c, op, op.head!);
    return op.target;
  }
  if (op.stage) await stageSelection(fresh, op.stage, agent);
  const result = await run(op.argv, { trustedHash, agent, ...op.options });
  if (op.argv[0] === 'commit') {
    const sha = await resolveRef(a.d, a.w, 'HEAD', a.signal);
    publish(a, c, op, sha);
    return 'Committed ' + sha + (op.options?.runHooks === false ? ' (hooks skipped)' : '');
  }
  if (op.argv[0] === 'branch') publish(a, c, op, op.head!);
  return result.data;
}

export function agentGitTools(d: ProjectsDeps, c: Catalog): ProjectGitTools {
  return {
    forge(owner) {
      const { r, t } = selection(d, c, owner);
      return { repoId: r.id, worktreeId: t.id };
    },
    async prepareForge(ctx, signal, { head, base, ref, path }) {
      for (const branch of [base, head]) if (branch !== undefined) d.git.validate(branch, 'branch');
      if (ref !== undefined) d.git.validate(ref, 'ref');
      if (path !== undefined) d.git.validate(path, 'path');
      const a = await checkout(
        d,
        c,
        { kind: 'status' },
        { ...ctx, allowHost: () => false },
        signal,
      );
      const branch = await branchOf(a);
      const headId = await headState(a);
      const headSha = headId ? d.git.oid(headId, a.w.format) : null;
      a.check();
      return {
        repoId: a.w.repoId,
        worktreeId: a.w.worktreeId,
        branch,
        headSha,
        binding: hash([a.fingerprint, a.trustedHash, branch, headSha]),
        check: a.check,
      };
    },
    available(owner) {
      try {
        selection(d, c, owner);
        return true;
      } catch {
        return false;
      }
    },
    async prepare(action, scope, initialSignal) {
      const first = await plan(d, c, action, scope, initialSignal);
      const { op, read, paths, binding } = first;
      const accountId =
        op.endpoint?.protocol === 'https' ? op.options?.transfer?.accountId : undefined;
      const push =
        action.kind === 'push' && op.head && op.branch
          ? {
              head: op.head,
              branch: op.branch,
              repoId: first.a.r.id,
              worktreeId: first.a.w.worktreeId,
            }
          : undefined;
      return {
        ...(push ? { push } : {}),
        ...(accountId ? { accountId } : {}),
        target: op.target,
        binding,
        paths,
        runsCode: !!op.runsCode,
        publish: !!op.publish,
        ...(op.endpoint ? { endpoint: op.endpoint } : {}),
        perform(signal, check, retry) {
          const dispatch = async () => {
            signal.throwIfAborted();
            check();
            if (op.endpoint && !scope.allowHost(op.endpoint))
              throw new KodaError('guardrail.denied');
            const fresh = await plan(d, c, action, scope, signal);
            if (fresh.binding !== binding) throw new KodaError('code.hash_stale');
            let success = false;
            try {
              const result = await execute(fresh, c, check, retry);
              success = true;
              return d.redact(result);
            } finally {
              if (!read) refresh(fresh.a, c, fresh.op, success);
            }
          };
          return read ? dispatch() : c.index.run(first.a.w.worktreeId, dispatch);
        },
      };
    },
  };
}
