import { isDeepStrictEqual } from 'node:util';
import type { ForgeTarget } from '../../forge';
import { httpsRepository, type GitToolPlan } from '../../code';
import type { NativeContext } from '../../integrations';
import { KodaError } from '../../kernel';
import { toolDigest } from '../../tools';
import { forgeOrigin } from './m5-knowledge-helper';
import {
  denied,
  type AccessDeps,
  type Authority,
  type Invocation,
} from './m6-native-access-authority';

function destination(
  target: ForgeTarget | null,
  repoId: string,
  accountId: string,
  host: string,
  sha: string,
) {
  if (
    !target ||
    target.expired ||
    target.provider !== 'gitlab' ||
    target.repoId !== repoId ||
    target.accountId !== accountId ||
    target.host !== host ||
    target.path.split('/').length < 2 ||
    sha.length !== (target.format === 'sha256' ? 64 : 40)
  )
    return denied();
  return structuredClone(target);
}

export function gitBranch(d: AccessDeps, i: Invocation, access: Authority) {
  const git = d.git();
  const { runId, sessionId, stepId, agentId } = i.call;
  const { worktreeId, base } = access.owner;
  const { repoId, branch, sha } = access.args;
  if (
    !worktreeId ||
    typeof repoId !== 'string' ||
    typeof branch !== 'string' ||
    typeof sha !== 'string'
  )
    return denied();
  const origin = forgeOrigin('gitlab', base ?? undefined);
  const url = new URL(origin);
  const host = url.hostname;
  const port = Number(url.port || 443);
  const allowHost = (target: { host: string; port: number }) =>
    target.host === host && target.port === port && git.allowHost({ runId, agentId, host, port });
  const target = destination(git.resolve(repoId, worktreeId), repoId, i.accountId, url.host, sha);
  const address = origin + '/' + target.path;
  const digests = ['', '.git'].map((ext) => toolDigest(httpsRepository(address + ext).href));
  const root = d.m3.guardrails.runs.forRun(runId)?.worktree;
  if (!root) return denied();
  const guard = () => {
    access.check();
    const run = d.m3.guardrails.runs.forRun(runId);
    if (
      run?.worktreeId !== worktreeId ||
      run.worktree !== root ||
      !allowHost({ host, port }) ||
      !isDeepStrictEqual(target, git.resolve(repoId, worktreeId))
    )
      return denied();
  };
  const expected = { head: sha, branch, worktreeId, repoId };
  function verifyPlan({ endpoint, push, accountId, runsCode }: GitToolPlan) {
    if (
      !isDeepStrictEqual(push, expected) ||
      accountId !== i.accountId ||
      runsCode ||
      endpoint?.protocol !== 'https' ||
      endpoint.separatePushUrl ||
      !digests.includes(endpoint.digest) ||
      !allowHost(endpoint)
    )
      throw new KodaError('code.hash_stale');
  }
  let used = false;
  const pushBranch: NonNullable<NativeContext['pushBranch']> = async (input) => {
    const { projectPath, verifyBranch, signal, origin: actual, accountId, ...args } = input;
    if (
      used ||
      accountId !== i.accountId ||
      origin !== actual ||
      projectPath !== target.path ||
      !isDeepStrictEqual(args, access.args)
    )
      return denied();
    used = true;
    const check = () => {
      signal.throwIfAborted();
      guard();
    };
    check();
    const plan = await git.gitTools.prepare(
      { kind: 'push', branch, force: false },
      { runId, sessionId, stepId, agentId, root, hostId: null, allowHost },
      signal,
    );
    check();
    verifyPlan(plan);
    await verifyBranch();
    check();
    // Reconcile the exact remote ref first. A lost reply must not cause a second publication.
    await plan.perform(signal, check, true);
  };
  return { guard, pushBranch };
}
