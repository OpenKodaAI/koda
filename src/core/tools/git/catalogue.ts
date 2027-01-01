import * as z from 'zod';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { GitToolAction, ProjectGitTools } from '../../code';
import type { DecisionFacts } from '../../guardrails';
import { KodaError } from '../../kernel';
import { executeOperation } from '../registry/operation';
import {
  type NativeOperation,
  DEFAULT_MAX_RESULT_TOKENS,
  GROUP_TIMEOUTS,
  defineTool,
  type ToolCtx,
} from '../registry/spec';

export interface GitEgress {
  allowHost(input: { runId: string; agentId: string; host: string; port: number }): boolean;
}

const path = z.string().min(1).max(4096);
const ref = z.string().min(1).max(1024);
const remote = ref.optional();
const branch = ref.optional();
const commit = z
  .strictObject({
    message: z
      .string()
      .min(1)
      .max(65536)
      .refine((value) => value.trim().length > 0 && !value.includes('\0')),
    paths: z.array(path).min(1).max(100).optional(),
    all: z.boolean().optional(),
    run_hooks: z.boolean().default(true),
  })
  .refine((input) => !(input.paths && input.all), 'Choose paths or all.');
const push = z.strictObject({
  remote,
  branch,
  force: z.boolean().default(false),
  set_upstream: z.boolean().optional(),
});

async function decide(
  git: ProjectGitTools,
  egress: GitEgress,
  action: GitToolAction,
  ctx: ToolCtx,
  base: readonly ToolClass[],
): Promise<NativeOperation> {
  const { runId, agentId, stepId, sessionId, signal, scope } = ctx;
  const plan = await git.prepare(
    action,
    {
      runId,
      agentId,
      sessionId,
      stepId,
      root: scope.workingRoot,
      hostId: scope.hostId,
      allowHost: ({ host, port }) => egress.allowHost({ runId, agentId, host, port }),
    },
    signal,
  );
  const force = action.kind === 'push' && action.force;
  const skipHooks = action.kind === 'commit' && !action.runHooks;
  const declared = [...base];
  if (plan.runsCode) declared.push('execute');
  if (force) declared.push('delete');
  if (plan.publish) declared.push('publish');
  const paths: NonNullable<DecisionFacts['paths']>[number][] = [];
  const access = action.kind === 'switch' || action.kind === 'stash' ? 'write' : 'read';
  for (const path of plan.paths) {
    signal.throwIfAborted();
    const { real, inRoots } = await scope.resolvePath(path, access);
    if (!inRoots || path !== real) throw new KodaError('code.path_denied');
    paths.push({ path: real, access });
  }
  const url = plan.endpoint;
  const facts: DecisionFacts = {
    git: { target: plan.target, skipHooks, force },
    paths,
    fileTool: access === 'write',
    urls: url ? [url.protocol + '://' + url.host + ':' + url.port + '/'] : [],
  };
  return {
    ...(plan.accountId ? { accountId: plan.accountId } : {}),
    binding: plan.binding,
    target: plan.target,
    declared,
    facts,
    processSet: plan.runsCode,
    remoteEffect: action.kind === 'push',
    async perform({ signal }, check, retry) {
      return { output: await plan.perform(signal, check, retry) };
    },
  };
}

export function gitTools(owner: ProjectGitTools, egress: GitEgress) {
  const read = ['read'] as const;
  const write = ['write'] as const;
  const network = ['write', 'network'] as const;
  function spec<I>(
    kind: GitToolAction['kind'],
    description: string,
    input: z.ZodType<I>,
    action: (value: I) => GitToolAction,
    base: readonly ToolClass[],
    additional: readonly ToolClass[] = [],
  ) {
    const prepare = (value: I, ctx: ToolCtx) => decide(owner, egress, action(value), ctx, base);
    return defineTool<I, unknown>({
      name: 'git_' + kind,
      group: 'git',
      origin: 'native',
      description,
      input,
      output: z.string(),
      classes: additional.length
        ? async (value, ctx) => (await prepare(value, ctx)).declared
        : base,
      ...(additional.length ? { listedClasses: [...base, ...additional] } : {}),
      operation: prepare,
      taints: ['log', 'show', 'pull', 'fetch'].includes(kind),
      timeout: GROUP_TIMEOUTS.git,
      maxResultTokens: DEFAULT_MAX_RESULT_TOKENS,
      concurrency: base === read ? 'parallel' : 'serial',
      deferred: false,
      view: { kind: 'run', labelKey: 'tool.label.ran', activityKey: 'tool.label.running' },
      available: (ctx) => owner.available(ctx),
      execute: executeOperation,
    });
  }
  return [
    spec(
      'status',
      'Show the active branch, staged, unstaged and untracked paths.',
      z.strictObject({}),
      () => ({ kind: 'status' }),
      read,
    ),
    spec(
      'diff',
      'Show unstaged changes, or the index when staged is true. Paths are literal.',
      z.strictObject({ path: path.optional(), staged: z.boolean().default(false) }),
      (v) => ({ kind: 'diff', ...v }),
      read,
    ),
    spec(
      'log',
      'List recent commits, optionally for one path. The default limit is 20.',
      z.strictObject({ path: path.optional(), limit: z.int().min(1).max(200).default(20) }),
      (v) => ({ kind: 'log', ...v }),
      read,
    ),
    spec(
      'show',
      'Show a commit and its patch by revision.',
      z.strictObject({ rev: ref }),
      (v) => ({ kind: 'show', ...v }),
      read,
    ),
    spec(
      'branch',
      'Create a local branch from a revision or HEAD without switching.',
      z.strictObject({ name: ref, from: ref.optional() }),
      (v) => ({ kind: 'branch', ...v }),
      write,
    ),
    spec(
      'switch',
      'Switch to an existing local branch.',
      z.strictObject({ name: ref }),
      (v) => ({ kind: 'switch', ...v }),
      write,
    ),
    spec(
      'stash',
      'Save tracked and untracked changes, or apply or pop the most recent stash.',
      z.strictObject({ action: z.enum(['push', 'apply', 'pop']) }),
      (v) => ({ kind: 'stash', ...v }),
      write,
      ['execute'],
    ),
    spec(
      'commit',
      'Commit staged changes. Choose paths for named files including new files, or all for tracked changes. Hooks run by default.',
      commit,
      ({ run_hooks, ...v }) => ({ kind: 'commit', ...v, runHooks: run_hooks }),
      write,
      ['execute'],
    ),
    spec(
      'fetch',
      'Fetch a named remote or the project remote.',
      z.strictObject({ remote }),
      (v) => ({ kind: 'fetch', ...v }),
      network,
    ),
    spec(
      'pull',
      'Fast-forward the checkout from the named remote branch. Defaults to the project remote and current branch.',
      z.strictObject({ remote, branch }),
      (v) => ({ kind: 'pull', ...v }),
      network,
      ['execute'],
    ),
    spec(
      'push',
      'Push HEAD to one branch. A fork requires both a named remote and a branch. Force requires an exact lease.',
      push,
      ({ set_upstream, ...v }) => ({ kind: 'push', ...v, setUpstream: set_upstream }),
      network,
      ['delete', 'publish'],
    ),
  ];
}
