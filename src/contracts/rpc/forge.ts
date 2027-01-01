import { oc, eventIterator } from '@orpc/contract';
import * as z from 'zod';
import {
  CodeLabelSchema as label,
  CodePathSchema as path,
  DiffFileSchema,
  FileStatSchema,
  ForgeStatusSchema,
  GitOidSchema,
  InlineCommentShape,
} from '../entities/code';
import {
  ExplanationEventSchema,
  ForgeResourceSchema,
  IssueSchema,
  IssueSummarySchema,
  IssueStateSchema,
  JobLogChunkSchema,
  MergeMethodSchema as method,
  PipelineSchema,
  PipelineSummarySchema,
  PullRequestSchema,
  PullStateSchema,
  PullSummarySchema,
  ReviewCommentSchema,
} from '../entities/forge';
import { idSchema } from '../schemas/ids';
import {
  commandInput,
  commandResult,
  CursorSchema,
  OkResultSchema,
  page,
  StreamIdSchema,
  streamFrame,
} from './common';
const repoId = idSchema('rep');
const agentId = idSchema('agt');
const sessionId = idSchema('ses');
const explanationId = idSchema('pxp');
const repo = { repoId };
const number = z.int().positive();
const subject = { repoId, number };
const pipeline = { repoId, pipelineId: label };
const cursor = CursorSchema.optional();
const title = z.string().trim().min(1).max(1024);
const body = z.string().max(131072);
const pull = commandResult(PullRequestSchema);
const comment = commandResult(ReviewCommentSchema);
const thread = { ...subject, threadId: label };
const review = z.enum(['comment', 'approve', 'request-changes']);
const reviewer = z.union([z.strictObject({ login: label }), z.strictObject({ agentId })]);
const ids = z.array(label).min(1).max(1000);
const run = commandResult(z.strictObject({ sessionId, runId: idSchema('run') }));
const seq = z.int().nonnegative();
const streamId = StreamIdSchema.optional();
const changes = commandInput({
  ...subject,
  title: title.optional(),
  body: body.optional(),
  ready: z.boolean().optional(),
  state: z.enum(['open', 'closed']).optional(),
}).refine((v) => [v.title, v.body, v.ready, v.state].some((x) => x !== undefined));
const fix = commandInput({
  repoId,
  number: number.optional(),
  pipelineId: label.optional(),
  checkIds: ids,
  agentId: agentId.optional(),
}).refine((v) => v.number !== undefined || v.pipelineId !== undefined);
const values = z.record(label, z.union([z.string().max(65536), z.boolean(), z.number()]));
export const forgeContract = {
  forgeStatus: oc.input(z.strictObject(repo)).output(ForgeStatusSchema),
  listPulls: oc
    .input(
      z.union([
        z.strictObject({ ...repo, state: PullStateSchema, cursor }),
        z.strictObject({ ...repo, state: z.literal('all'), cacheOnly: z.literal(true), cursor }),
      ]),
    )
    .output(page(PullSummarySchema, 30)),
  getPull: oc.input(z.strictObject(subject)).output(PullRequestSchema),
  pullFiles: oc.input(z.strictObject({ ...subject, cursor })).output(page(FileStatSchema, 100)),
  pullDiff: oc.input(z.strictObject({ ...subject, path })).output(DiffFileSchema),
  pullTimeline: oc
    .input(z.strictObject({ ...subject, cursor }))
    .output(page(ReviewCommentSchema, 50)),
  listIssues: oc
    .input(z.strictObject({ ...repo, state: IssueStateSchema.optional(), cursor }))
    .output(page(IssueSummarySchema, 100)),
  getIssue: oc.input(z.strictObject(subject)).output(IssueSchema),
  listPipelines: oc
    .input(z.strictObject({ ...repo, branch: label.optional(), cursor }))
    .output(page(PipelineSummarySchema, 100)),
  getPipeline: oc.input(z.strictObject(pipeline)).output(PipelineSchema),
  createPull: oc
    .input(
      commandInput({
        worktreeId: idSchema('wtr'),
        title,
        body,
        draft: z.boolean().optional(),
        base: label.optional(),
      }),
    )
    .output(pull),
  updatePull: oc.input(changes).output(pull),
  submitReview: oc
    .input(
      commandInput({
        ...subject,
        action: review,
        body: body.optional(),
        notes: z.array(idSchema('rvn')).max(500).optional(),
      }),
    )
    .output(pull),
  addReviewComment: oc.input(commandInput({ ...subject, ...InlineCommentShape })).output(comment),
  replyThread: oc.input(commandInput({ ...thread, body: body.min(1) })).output(comment),
  resolveThread: oc.input(commandInput({ ...thread, resolved: z.boolean() })).output(comment),
  sendCommentsToAgent: oc
    .input(commandInput({ ...subject, commentIds: ids }))
    .output(commandResult(z.strictObject({ sessionId }))),
  requestReview: oc.input(commandInput({ ...subject, reviewer })).output(pull),
  merge: oc
    .input(
      commandInput({
        ...subject,
        method,
        expectedHeadSha: GitOidSchema,
        deleteBranch: z.boolean().optional(),
        acceptNonAtomicHead: z.literal(true).optional(),
      }),
    )
    .output(pull),
  deleteMergedBranch: oc
    .input(
      commandInput({
        ...subject,
        expectedSourceBranch: label,
        expectedHeadSha: GitOidSchema,
        acceptNonAtomicHead: z.literal(true),
      }),
    )
    .output(OkResultSchema),
  setAutoMerge: oc.input(commandInput({ ...subject, enabled: z.boolean(), method })).output(pull),
  rerunChecks: oc
    .input(commandInput({ repoId, ids, failedOnly: z.boolean().optional() }))
    .output(OkResultSchema),
  cancelPipeline: oc.input(commandInput(pipeline)).output(OkResultSchema),
  dispatchWorkflow: oc
    .input(commandInput({ repoId, workflow: label, ref: label, inputs: values.optional() }))
    .output(OkResultSchema),
  fixChecks: oc.input(fix).output(run),
  explainFailure: oc
    .input(commandInput({ ...pipeline, jobId: label.optional() }))
    .output(commandResult(z.strictObject({ explanationId }))),
  assignIssue: oc
    .input(commandInput({ ...subject, agentId }))
    .output(
      commandResult(z.strictObject({ taskId: idSchema('tsk'), worktreeId: idSchema('wtr') })),
    ),
  refreshForge: oc
    .input(commandInput({ repoId, resource: ForgeResourceSchema.optional() }))
    .output(OkResultSchema),
  jobLog: oc
    .input(z.strictObject({ repoId, jobId: label, after: seq.optional(), streamId }))
    .output(eventIterator(streamFrame(JobLogChunkSchema, seq))),
  explanation: oc
    .input(z.strictObject({ explanationId, streamId }))
    .output(eventIterator(streamFrame(ExplanationEventSchema, seq))),
};
