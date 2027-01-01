import type { ForgeCheckoutPlan, ForgeOperands, ProjectGitTools } from '../code';
import { authority, reads, awaitAccount } from './agent-access';
import type {
  ForgeAgentTools,
  ForgeToolContext,
  ForgeAction,
  ForgeToolResult,
} from './agent-ports';
import { ciAction } from './agent-pipelines';
import { issueAction } from './agent-issues';
import { pullAction } from './agent-pulls';
import { describe, refresh, subject, type Subject } from './agent-subject';
import { Client } from './client';
import { digest, fail, scope } from './protocol';
import type { Pool } from './quota';

// The wire body keys the durable receipt. Normalize unordered arguments before binding
// and dispatch so a new step cannot repeat a lost request by reordering its input.
function canonicalAction(a: ForgeAction): ForgeAction {
  if (a.kind === 'ci_dispatch') {
    const entries = Object.entries(a.inputs).sort(([k], [l]) => (k < l ? -1 : k > l ? 1 : 0));
    return { ...a, inputs: Object.fromEntries(entries) };
  }
  if (a.kind === 'issue_create' || a.kind === 'issue_list')
    return { ...a, labels: [...new Set(a.labels)].sort() };
  return { ...a };
}

function operands(a: ForgeAction): ForgeOperands {
  switch (a.kind) {
    case 'pr_create':
      return { base: a.base, head: a.head };
    case 'ci_dispatch':
    case 'ci_list':
      return { ref: a.ref };
    case 'pr_comment':
      return { path: a.path };
    default:
      return {};
  }
}
async function inspect(
  git: ProjectGitTools,
  a: ForgeAction,
  ctx: ForgeToolContext,
  signal: AbortSignal,
) {
  if (signal.aborted) fail('rpc.cancelled');
  return git.prepareForge?.(ctx, signal, operands(a)) ?? fail('tool.unavailable');
}
function run(c: Client, a: ForgeAction, s: Subject, w: ForgeCheckoutPlan, agentId: string) {
  if (a.kind.startsWith('ci_')) return ciAction(c, a);
  if (a.kind.startsWith('issue_')) return issueAction(c, a);
  return pullAction(c, a, s, w, agentId);
}
async function execute(
  c: Client,
  a: ForgeAction,
  s: Subject,
  w: ForgeCheckoutPlan,
  agentId: string,
) {
  try {
    return await c.receipts.verify(async (): Promise<ForgeToolResult> => {
      c.check();
      const result = await run(c, a, s, w, agentId);
      if (reads(a.kind)) await c.agent?.checkout();
      c.check();
      if (c.stale) return { ...result, output: { ...result.output, stale: c.stale } };
      return result;
    });
  } catch (error) {
    if (c.receipts.uncertain) fail('run.outcome_unknown');
    throw error;
  }
}
export function agentTools(pool: Pool): ForgeAgentTools {
  return (git, policy, wait) => ({
    access(name, owner, stepId) {
      try {
        return authority(pool, git, policy, name, owner, stepId).access;
      } catch {
        return null;
      }
    },
    async prepare(input, ctx, signal) {
      const a = canonicalAction(input);
      const resolve = () => authority(pool, git, policy, a.kind, ctx, ctx.stepId);
      const initial = resolve();
      const w = await inspect(git, a, ctx, signal);
      const { repoId, worktreeId } = initial.checkout;
      function current() {
        w.check();
        if (
          w.repoId !== repoId ||
          w.worktreeId !== worktreeId ||
          resolve().binding !== initial.binding
        )
          fail('code.hash_stale');
      }
      current();
      const local = new Client(pool, repoId, signal, worktreeId);
      if (scope(local.t) !== scope(initial.target)) fail('code.hash_stale');
      const s = subject(local, a, w);
      const target = [local.t.host + '/' + local.t.path, describe(a, s)].filter(Boolean).join(' ');
      const nonAtomic = local.bb && a.kind === 'pr_merge' && s?.kind === 'pull';
      return {
        ...initial.access,
        target,
        repoId,
        binding: digest(initial.binding, w.binding, a, s),
        ...(nonAtomic
          ? { nonAtomicHead: a.method + ' · ' + s.head + ' · ' + local.t.path + ' #' + s.number }
          : {}),
        async perform(signal, check, retry) {
          function live() {
            check();
            current();
          }
          async function checkout() {
            live();
            const next = await inspect(git, a, ctx, signal);
            if (next.binding !== w.binding) fail('code.hash_stale');
            live();
          }
          try {
            await checkout();
            const c = new Client(pool, repoId, signal, worktreeId, {
              check: live,
              checkout,
              async refresh(client) {
                live();
                // A retry may reconcile an existing receipt, but cannot issue another remote mutation.
                if (retry) fail('run.outcome_unknown');
                const continuingRetry =
                  a.kind === 'ci_rerun' && a.failed_only && client.gl && client.receipts.uncertain;
                await refresh(client, s, continuingRetry);
              },
            });
            if (scope(c.t) !== scope(initial.target)) fail('code.hash_stale');
            return await execute(c, a, s, w, ctx.agentId);
          } catch (error) {
            if (wait)
              await awaitAccount(
                { wait, pool, git, policy, name: a.kind, ctx, binding: initial.binding },
                error,
                signal,
              );
            throw error;
          }
        },
      };
    },
  });
}
