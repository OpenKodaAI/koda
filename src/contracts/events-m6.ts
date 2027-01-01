import * as z from 'zod';
import { producer } from './event-producer';
import { CodeLabelSchema as label, CodePathSchema, GitOidSchema } from './entities/code';
import { CliRuntimeSchema, CredentialIdSchema } from './entities/provider';
import {
  InterruptReasonSchema,
  RuntimeRateLimitSchema,
  RuntimeUsageSchema,
} from './entities/runtime';
import {
  InstallKindSchema,
  RuntimeAckIdSchema,
  RuntimeAckRowsSchema,
} from './entities/runtime-access';
import { idSchema } from './schemas/ids';

const code = producer('L20 §3.6');
const runtime = producer('L05 §3.3');
const count = z.int().nonnegative();
const agentId = idSchema('agt');
const sessionId = idSchema('ses');
const credentialId = CredentialIdSchema;
const hostId = idSchema('hst');
const machine = hostId.nullable();
const session = z.strictObject({ agentId, sessionId });
const ack = z.strictObject({
  runtime: CliRuntimeSchema,
  targetKey: z.union([z.literal('local'), hostId.refine((id) => id !== 'hst_local')]),
});
const terminal = z.strictObject({ terminalId: idSchema('trm') });
const worktreeId = idSchema('wtr');
const repo = z.strictObject({ repoId: idSchema('rep') });
const tree = repo.extend({ worktreeId });
const reference = repo.extend({
  branch: label.optional(),
  headSha: GitOidSchema.optional(),
  worktreeId: worktreeId.optional(),
  agentId: agentId.optional(),
  createdByKoda: z.boolean(),
});
const dedupKey = z.string().min(1).max(1024);
const branch = reference.extend({ branch: label });
const occurrence = reference.extend({
  dedupKey,
  number: z.union([z.int().positive(), label]),
  state: label.optional(),
});
const issue = occurrence.extend({ number: z.int().positive(), authorLogin: label });
const decision = z.enum(['approved', 'changes-requested', 'review-required']);
const pull = issue.extend({
  headSha: GitOidSchema,
  draft: z.boolean().optional(),
  reviewDecision: decision.optional(),
});
const counts = { additions: count.nullable(), deletions: count.nullable() };
const checks = reference.extend({ headSha: GitOidSchema, number: z.int().positive().optional() });
const port = z.strictObject({
  port: z.int().min(1).max(65535),
  pid: z.int().positive().optional(),
  label,
  state: z.enum(['listening', 'unavailable']),
});
export const M6_EVENT_CATALOGUE = {
  'runtime.detected': runtime(true, z.strictObject({ hostId: machine, kind: InstallKindSchema })),
  'runtime.auth_changed': runtime(true, z.strictObject({ credentialId, signedIn: z.boolean() })),
  'runtime.killed': runtime(true, session.extend({ reason: InterruptReasonSchema })),
  'runtime.full_access_acknowledged': {
    ...runtime(true, ack.extend({ ackId: RuntimeAckIdSchema, rows: RuntimeAckRowsSchema.min(1) })),
    audit: true,
  },
  'runtime.full_access_revoked': { ...runtime(true, ack), audit: true },
  'runtime.bridge_rejected': {
    ...runtime(true, z.strictObject({ hostId: machine, sessionId, count: z.int().positive() })),
    audit: true,
  },
  'runtime.process_started': runtime(
    false,
    session.extend({ runtime: CliRuntimeSchema, cwd: CodePathSchema }),
  ),
  'runtime.process_exited': runtime(
    false,
    session.extend({
      cwd: CodePathSchema.optional(),
      code: z.int().nullable(),
      signal: label.nullable(),
    }),
  ),
  'runtime.usage_reported': runtime(
    false,
    session.extend({ credentialId, report: RuntimeUsageSchema }),
  ),
  'runtime.rate_limit_reported': runtime(
    false,
    session.extend({ credentialId, report: RuntimeRateLimitSchema }),
  ),
  'repo.added': code(true, repo),
  'repo.trusted': code(false, repo),
  'repo.removed': code(true, repo),
  'worktree.created': code(false, tree),
  'worktree.removed': code(false, tree),
  'worktree.setup_failed': code(true, tree),
  'worktree.cleanup_scheduled': code(
    true,
    tree.extend({
      targetDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    }),
  ),
  'worktree.head_changed': code(false, z.strictObject({ worktreeId, head: GitOidSchema })),
  'git.branch_created': code(true, branch.extend({ dedupKey })),
  'commit.created': code(false, branch.extend({ headSha: GitOidSchema })),
  'branch.pushed': code(false, branch.extend({ headSha: GitOidSchema })),
  'pr.opened': code(true, pull.extend({ ...counts, draft: z.boolean() })),
  'pr.ready_for_review': code(true, pull),
  'pr.review_requested': code(true, pull.extend({ reviewer: label })),
  'pr.review_submitted': code(
    true,
    pull.extend({
      state: z.enum(['approved', 'changes_requested', 'commented']),
      reviewDecision: decision,
      reviewId: label,
      reviewer: label,
    }),
  ),
  'pr.updated': code(true, pull.extend(counts)),
  'pr.merged': code(true, pull),
  'pr.closed': code(true, pull),
  'checks.updated': code(
    false,
    checks.extend({ state: z.enum(['pending', 'running', 'passing', 'failing']) }),
  ),
  'checks.completed': code(
    true,
    checks.extend({ dedupKey, state: z.enum(['passing', 'failing']) }),
  ),
  'pipeline.failed': code(true, occurrence),
  'issue.opened': code(true, issue),
  'issue.updated': code(true, issue),
  'issue.assigned': code(false, issue.omit({ dedupKey: true })),
  'release.published': code(true, occurrence),
  'terminal.opened': code(false, terminal),
  'terminal.exited': code(false, terminal.extend({ state: z.int().nullable() })),
  'terminal.closed': code(false, terminal),
  'ports.changed': code(
    false,
    z.strictObject({
      worktreeId: worktreeId.optional(),
      hostId: hostId.optional(),
      ports: z.array(port).max(1000),
    }),
  ),
} as const;
