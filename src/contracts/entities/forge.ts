import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { CodeLabelSchema as label, CodePathSchema as path, GitOidSchema } from './code';

import { HttpsUrlSchema } from './settings';
import { Sha256Schema } from './uploads';

const count = z.int().nonnegative();
const browserLink = HttpsUrlSchema.refine((raw) => {
  const url = URL.parse(raw);
  return (
    !!url &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    !/[\p{Cc}\s\\?#]/u.test(raw)
  );
}).optional();
const at = z.iso.datetime();
const agentId = idSchema('agt').optional();
const repoId = idSchema('rep');
const number = z.int().positive();
const body = z.string().max(131072);
const status = z.enum(['success', 'failure', 'running', 'queued', 'skipped', 'cancelled']);
const log = z
  .string()
  .max(65536)
  .refine((text) => new TextEncoder().encode(text).byteLength <= 65536);
const job = z.strictObject({
  id: label,
  name: label,
  status,
  durationSeconds: z.number().nonnegative().optional(),
  steps: z
    .array(z.strictObject({ name: label, status }))
    .max(1000)
    .optional(),
});
export const CheckSchema = job.extend({
  detail: z.string().max(8192).optional(),
  log: log.optional(),
});
const author = z.strictObject({ name: label, kind: z.enum(['human', 'agent']), agentId });
const comment = z.strictObject({
  id: label,
  author: author.extend({ kind: z.enum(['human', 'agent', 'bot']) }),
  at,
  body,
  path: path.optional(),
  line: number.optional(),
  side: z.enum(['old', 'new']).optional(),
  threadId: label.optional(),
  resolved: z.boolean().optional(),
  review: z.enum(['approved', 'changes-requested', 'commented']).optional(),
});
export const ReviewCommentSchema = comment.extend({
  replies: z.array(comment).max(500).optional(),
});
export const PullStateSchema = z.enum(['open', 'draft', 'merged', 'closed']);
export const MergeMethodSchema = z.enum(['squash', 'merge', 'rebase']);
export const PullSummarySchema = z.strictObject({
  repoId,
  number,
  title: z.string().max(1024),
  body,
  state: PullStateSchema,
  commentCount: count.nullable().optional(),
  fixAgentId: agentId,
  author,
  sourceBranch: label,
  targetBranch: label,
  headSha: GitOidSchema,
  /** The source branch is in another repository. Its name says nothing about a branch here. */
  fork: z.boolean().optional(),
  added: count.nullable(),
  removed: count.nullable(),
  filesChanged: count.nullable(),
  commits: count.nullable(),
  labels: z.array(label).max(500),
  reviewers: z
    .array(
      z.strictObject({
        name: label,
        state: z.enum(['approved', 'changes-requested', 'pending', 'commented']),
      }),
    )
    .max(500),
  reviewDecision: z.enum(['approved', 'changes-requested', 'review-required']),
  mergeable: z.enum(['clean', 'conflicts', 'blocked', 'checking']),
  autoMerge: z.boolean().optional(),
  checks: z.array(CheckSchema.omit({ log: true })).max(1000),
  comments: z.array(ReviewCommentSchema).max(3),
  linked: z
    .array(
      z.strictObject({ kind: z.enum(['task', 'issue']), id: label, title: z.string().max(1024) }),
    )
    .max(100)
    .optional(),
  createdAt: at,
  updatedAt: at,
});
export const PullRequestSchema = PullSummarySchema.extend({
  comments: z.array(ReviewCommentSchema).max(50),
  checks: z.array(CheckSchema).max(1000),
});
export const IssueStateSchema = z.enum(['open', 'closed']);
export const IssueSummarySchema = z.strictObject({
  repoId,
  number,
  title: z.string().max(1024),
  body,
  state: IssueStateSchema,
  url: browserLink,
  commentCount: count.nullable().optional(),
  author: label,
  labels: z.array(z.strictObject({ name: label, hue: z.number().min(0).max(360) })).max(500),
  assigneeAgentId: agentId,
  source: z.enum(['github', 'gitlab', 'linear', 'jira']),
  createdAt: at,
});
export const IssueSchema = IssueSummarySchema.extend({
  assignmentAvailable: z.boolean().optional(),
  comments: z.array(z.strictObject({ id: label, author: label, at, body })).max(50),
});
const stage = z.strictObject({ name: label, jobs: z.array(job).max(1000) });
export const PipelineSummarySchema = z.strictObject({
  id: label,
  repoId,
  name: label,
  branch: label,
  commitSha: GitOidSchema,
  workflowUrl: browserLink,
  commitMessage: z.string().max(65536),
  trigger: z.enum(['push', 'pull-request', 'schedule', 'manual', 'other']),
  status,
  startedAt: at,
  attemptKey: Sha256Schema.optional(),
  durationSeconds: z.number().nonnegative().optional(),
  stages: z.array(stage).max(1000),
  stagesInferred: z.boolean().optional(),
  failureSummary: z.string().max(65536).optional(),
});
export const PipelineSchema = PipelineSummarySchema.extend({
  stages: z
    .array(stage.extend({ jobs: z.array(job.extend({ log: log.optional() })).max(1000) }))
    .max(1000),
});
export const ForgeResourceSchema = z.enum(['pulls', 'issues', 'pipelines', 'checks']);
export const JobLogChunkSchema = z.union([
  z.strictObject({ offset: count, text: log }),
  z.strictObject({ done: z.literal(true) }),
]);
export const ExplanationEventSchema = z.strictObject({
  state: z.enum(['running', 'done', 'failed']),
  summaryDelta: z.string().max(65536).optional(),
});
export type PullRequestView = z.infer<typeof PullRequestSchema>;
export type ReviewCommentView = z.infer<typeof ReviewCommentSchema>;
export type PipelineView = z.infer<typeof PipelineSchema>;
export type IssueView = z.infer<typeof IssueSchema>;
export type ForgeResource = z.infer<typeof ForgeResourceSchema>;
export type JobLogChunk = z.infer<typeof JobLogChunkSchema>;
export type ExplanationEvent = z.infer<typeof ExplanationEventSchema>;
