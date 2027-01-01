import * as z from 'zod';
import {
  MergeMethodSchema,
  PullStateSchema,
  IssueStateSchema,
} from '@koda/contracts/entities/forge';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { AgentForge, ForgeAction, ForgeCard, ForgeToolName } from '../../forge';
import { KodaError } from '../../kernel';
import { executeOperation } from '../registry/operation';
import {
  type NativeOperation,
  type ToolCtx,
  DEFAULT_MAX_RESULT_TOKENS,
  GROUP_TIMEOUTS,
  defineTool,
} from '../registry/spec';
import { forgeBlock, pipelineIdSchema as pipeline_id } from './blocks';

const number = z.int().positive();
const numbered = z.strictObject({ number });
const title = z.string().trim().min(1).max(1024);
const body = z.string().max(131072);
const nonempty = body.refine((v) => !!v.trim());
const labels = z.array(z.string().trim().min(1).max(200)).max(100).default([]);
const ref = z.string().min(1).max(1024);
const segment = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => s !== '.' && s !== '..' && !/[\\/\0]/.test(s));
const inputs = z
  .record(
    z
      .string()
      .min(1)
      .max(128)
      .refine((k) => k !== '__proto__'),
    z.union([z.string().max(65536), z.number(), z.boolean()]),
  )
  .refine((r) => Object.keys(r).length <= 100)
  .default({});
const comment = z
  .strictObject({
    number,
    body: nonempty,
    path: z.string().min(1).max(4096).optional(),
    line: number.optional(),
  })
  .refine(
    (v) => (v.path === undefined) === (v.line === undefined),
    'Provide both path and line for an inline comment.',
  );

function cards(name: ForgeToolName, repoId: string, blocks: ForgeCard[], read: boolean) {
  return blocks.map((block) => {
    const valid = forgeBlock(name, repoId, block);
    if (!valid) throw new KodaError(read ? 'forge.unavailable' : 'run.outcome_unknown');
    return valid;
  });
}
async function decide(
  owner: AgentForge,
  action: ForgeAction,
  ctx: ToolCtx,
  classes: readonly ToolClass[],
): Promise<NativeOperation> {
  const { runId, agentId, sessionId, stepId, signal, scope } = ctx;
  const plan = await owner.prepare(
    action,
    { runId, agentId, sessionId, stepId, root: scope.workingRoot, hostId: scope.hostId },
    signal,
  );
  const { target, binding, accountId, integrationId, nonAtomicHead } = plan;
  const read = classes.includes('read');
  return {
    target,
    binding,
    accountId,
    declared: [...classes],
    remoteEffect: !read,
    facts: {
      git: { target, skipHooks: false, force: false, ...(nonAtomicHead ? { nonAtomicHead } : {}) },
      paths: [],
      urls: [plan.origin],
      ...(classes.includes('send') ? { recipient: { integrationId, accountId, target } } : {}),
    },
    async perform({ signal }, check, retry) {
      const result = await plan.perform(signal, check, retry);
      const blocks = result.blocks?.length
        ? cards(action.kind, plan.repoId, result.blocks, read)
        : undefined;
      return { output: result.output, ...(blocks ? { blocks } : {}) };
    },
  };
}
export function forgeTools(owner: AgentForge) {
  const read = ['read', 'network'] as const;
  const write = ['network', 'write'] as const;
  const send = ['network', 'send'] as const;
  function spec<I extends object, K extends ForgeToolName>(
    name: K,
    description: string,
    input: z.ZodType<I>,
    classes: readonly ToolClass[],
    action: (value: I) => ForgeAction & { kind: K },
  ) {
    return defineTool<I, unknown>({
      name,
      description,
      group: 'forge',
      origin: 'native',
      input,
      classes,
      output: z.record(z.string(), z.unknown()),
      operation: (value, ctx) => decide(owner, action(value), ctx, classes),
      integration(_args, run, stepId) {
        const access = owner.access(
          name,
          { agentId: run.agentId, sessionId: run.sessionId, runId: run.runId ?? undefined },
          stepId,
        );
        return access ? { grant: access.grant, classes, urls: [access.origin] } : null;
      },
      taints: classes === read,
      timeout: GROUP_TIMEOUTS.forge,
      maxResultTokens: DEFAULT_MAX_RESULT_TOKENS,
      concurrency: classes === read ? 'parallel' : 'serial',
      deferred: false,
      view: { kind: 'tool', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
      available: (ctx) => owner.access(name, ctx) !== null,
      execute: executeOperation,
    });
  }
  return [
    spec(
      'pr_list',
      'List pull requests in this project.',
      z.strictObject({ state: PullStateSchema.or(z.literal('all')).default('open') }),
      read,
      (v) => ({ kind: 'pr_list', ...v }),
    ),
    spec('pr_get', 'Read a pull request, discussion threads and checks.', numbered, read, (v) => ({
      kind: 'pr_get',
      ...v,
    })),
    spec('pr_diff', 'Read the files and hunks at a pull request head.', numbered, read, (v) => ({
      kind: 'pr_diff',
      ...v,
    })),
    spec(
      'pr_create',
      'Open a pull request from the pushed session branch. Draft by default.',
      z.strictObject({ title, body, head: ref, base: ref, draft: z.boolean().default(true) }),
      send,
      (v) => ({ kind: 'pr_create', ...v }),
    ),
    spec(
      'pr_comment',
      'Comment on a pull request already read. Supply a path and new line number to comment inline.',
      comment,
      send,
      (v) => ({ kind: 'pr_comment', ...v }),
    ),
    spec(
      'pr_review',
      'Submit a review on a pull request already read. Only the supplied review is submitted.',
      z
        .strictObject({ number, event: z.enum(['approve', 'comment', 'request-changes']), body })
        .refine((v) => v.event === 'approve' || !!v.body.trim()),
      send,
      (v) => ({ kind: 'pr_review', ...v }),
    ),
    spec(
      'pr_reply',
      'Reply to a discussion thread returned by pr_get.',
      z.strictObject({ thread_id: segment, body: nonempty }),
      send,
      (v) => ({ kind: 'pr_reply', ...v }),
    ),
    spec(
      'pr_merge',
      'Merge a pull request at its reviewed head. Keep the source branch.',
      z.strictObject({ number, method: MergeMethodSchema.default('squash') }),
      ['network', 'publish'],
      (v) => ({ kind: 'pr_merge', ...v }),
    ),
    spec(
      'ci_list',
      'List CI runs in this project, optionally on a ref.',
      z.strictObject({ ref: ref.optional() }),
      read,
      (v) => ({ kind: 'ci_list', ...v }),
    ),
    spec(
      'ci_logs',
      'Read log tails from one pipeline or a particular job in it.',
      z.strictObject({ pipeline_id, job_id: segment.optional() }),
      read,
      (v) => ({ kind: 'ci_logs', ...v }),
    ),
    spec(
      'ci_rerun',
      'Retry failed jobs by default, or rerun a whole pipeline where supported.',
      z.strictObject({ pipeline_id, failed_only: z.boolean().default(true) }),
      write,
      (v) => ({ kind: 'ci_rerun', ...v }),
    ),
    spec(
      'ci_cancel',
      'Cancel an active pipeline previously read.',
      z.strictObject({ pipeline_id }),
      write,
      (v) => ({ kind: 'ci_cancel', ...v }),
    ),
    spec(
      'ci_dispatch',
      'Start a remote workflow on the pushed session branch.',
      z.strictObject({ workflow: segment, ref, inputs }),
      ['network', 'execute', 'publish'],
      (v) => ({ kind: 'ci_dispatch', ...v }),
    ),
    spec(
      'issue_list',
      'List issues with all requested labels.',
      z.strictObject({ state: IssueStateSchema.or(z.literal('all')).default('open'), labels }),
      read,
      (v) => ({ kind: 'issue_list', ...v }),
    ),
    spec('issue_get', 'Read an issue and its discussion.', numbered, read, (v) => ({
      kind: 'issue_get',
      ...v,
    })),
    spec(
      'issue_create',
      'Open an issue on the project tracker.',
      z.strictObject({ title, body, labels }),
      send,
      (v) => ({ kind: 'issue_create', ...v }),
    ),
    spec(
      'issue_comment',
      'Comment on an issue already read.',
      z.strictObject({ number, body: nonempty }),
      send,
      (v) => ({ kind: 'issue_comment', ...v }),
    ),
    spec('issue_close', 'Close an open issue already read.', numbered, write, (v) => ({
      kind: 'issue_close',
      ...v,
    })),
  ];
}
