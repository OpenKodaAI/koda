import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { AgentIdSchema, IntegrationIdSchema } from './agent-parts';
import { AccountIdSchema } from './integrations';
import { Sha256Schema } from './uploads';

export const CodePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => !path.includes('\0'));
export const CodeLabelSchema = z.string().min(1).max(256);
export const GitOidSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const GitProviderSchema = z.enum(['github', 'gitlab', 'bitbucket', 'local']);
export const CodeHostSchema = z.strictObject({
  id: idSchema('hst'),
  name: CodeLabelSchema,
  kind: z.enum(['local', 'ssh', 'cloud']),
  address: z.string().max(2048).optional(),
  status: z.enum(['online', 'offline', 'connecting']),
});
const author = z
  .string()
  .max(256)
  .refine((value) => !/[<>\r\n\0]/.test(value));
const signing = z.strictObject({
  kind: z.enum(['none', 'ssh', 'gpg']),
  key: z
    .string()
    .max(4096)
    .refine((value) => !/PRIVATE KEY|[\r\n\0]/i.test(value))
    .optional(),
});
export const GitProfileInputSchema = z.strictObject({
  label: z.string().max(80),
  provider: GitProviderSchema,
  accountId: AccountIdSchema.optional(),
  authorName: author,
  authorEmail: author,
  signing,
});
export const GitProfileSchema = GitProfileInputSchema.extend({
  id: idSchema('gpr'),
  isDefault: z.boolean(),
  integrationId: IntegrationIdSchema.optional(),
  handle: CodeLabelSchema.optional(),
  accountState: z.enum(['local', 'ok', 'needs-sign-in', 'missing', 'expired', 'offline']),
});
export const GitProfilesSchema = z.array(GitProfileSchema).max(500);
export const WorktreeNameSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
export const WorktreeStateSchema = z.enum([
  'creating',
  'copying',
  'setup',
  'ready',
  'archiving',
  'removing',
  'missing',
  'failed',
]);
export const WorktreeSchema = z.strictObject({
  id: idSchema('wtr'),
  repoId: idSchema('rep'),
  name: WorktreeNameSchema,
  displayPath: CodePathSchema.optional(),
  branch: CodeLabelSchema,
  baseBranch: CodeLabelSchema,
  primary: z.boolean(),
  added: z.int().nonnegative(),
  removed: z.int().nonnegative(),
  sessionIds: z.array(idSchema('ses')).max(10000),
  status: z.enum(['working', 'needs-you', 'done', 'failed', 'idle']),
  state: WorktreeStateSchema,
  warnings: z
    .array(z.enum(['copy_limit', 'offline']))
    .max(2)
    .optional(),
  keepAfterMerge: z.boolean().optional(),
  setupState: z.enum(['none', 'running', 'done', 'failed', 'skipped']),
  originPullHead: z.enum(['same-repo', 'fork']).optional(),
  pullRequestNumber: z.int().positive().optional(),
  checks: z.enum(['passing', 'failing', 'pending']).optional(),
});
export const RepoSchema = z.strictObject({
  id: idSchema('rep'),
  name: CodeLabelSchema,
  owner: CodeLabelSchema,
  host: GitProviderSchema,
  hostId: idSchema('hst'),
  defaultBranch: CodeLabelSchema,
  remoteName: CodeLabelSchema,
  objectFormat: z.enum(['sha1', 'sha256']),
  worktrees: z.array(WorktreeSchema).max(50),
  gitProfileId: idSchema('gpr').optional(),
  reviewerAgentId: AgentIdSchema.optional(),
  ciAgentId: AgentIdSchema.optional(),
  trust: z.enum(['trusted', 'untrusted']),
  /** False for a folder without a Git repository. Its branches and its object format mean nothing. */
  git: z.boolean().optional(),
});
/** What is around a project without Git, and whether Koda offers to start a repository in it. */
export const PlainFolderSchema = z.strictObject({
  /** The name of the repository that the folder is part of. */
  inside: CodeLabelSchema.optional(),
  /** The names of the repositories directly in it. */
  contains: z.array(CodeLabelSchema).max(20),
  canStartGit: z.boolean(),
});
export const ForgeStatusSchema = z.strictObject({
  account: z.strictObject({ id: AccountIdSchema, handle: CodeLabelSchema.optional() }).optional(),
  state: z.enum(['ok', 'no-account', 'expired', 'rate-limited', 'offline']),
  resetAt: z.iso.datetime().optional(),
});
const scripts = z.strictObject({
  hash: Sha256Schema,
  commands: z.array(z.string().max(4096)).max(100),
  approved: z.boolean(),
});
export const TrustPreviewSchema = z.strictObject({
  realpath: CodePathSchema,
  gitConfigHash: Sha256Schema,
  reviewHash: Sha256Schema,
  changedKeys: z.array(CodePathSchema).max(10000).optional(),
  entries: z
    .array(
      z.strictObject({
        kind: z.enum(['hook', 'config', 'file']),
        name: CodePathSchema,
        display: z.string().max(4096),
      }),
    )
    .max(5000),
  setup: scripts.optional(),
  archive: scripts.optional(),
});
export const RepoDetailsSchema = RepoSchema.extend({
  forgeStatus: ForgeStatusSchema,
  preview: TrustPreviewSchema.optional(),
  /** Only when `git` is false. */
  folder: PlainFolderSchema.optional(),
});
export const NoteScopeSchema = z.union([
  idSchema('wtr'),
  z.string().regex(/^pr:rep_[0-9A-HJKMNP-TV-Z]{26}#[1-9][0-9]{0,14}$/),
]);
export const InlineCommentShape = {
  path: CodePathSchema,
  line: z.int().positive(),
  side: z.enum(['old', 'new']),
  body: z.string().trim().min(1).max(20000),
};
export const DiffNoteSchema = z.strictObject({
  ...InlineCommentShape,
  id: idSchema('rvn'),
  scope: NoteScopeSchema,
  at: z.iso.datetime(),
  author: z.strictObject({
    name: CodeLabelSchema,
    kind: z.enum(['human', 'agent']),
    agentId: AgentIdSchema.optional(),
  }),
  commitSha: GitOidSchema.optional(),
  sentToAgent: z.boolean(),
});
export const GitCommitSchema = z.strictObject({
  sha: GitOidSchema,
  message: z.string().max(65536),
  author: z.string().max(1024),
  at: z.iso.datetime(),
});
export const FileStatSchema = z.strictObject({
  revealOnly: z.boolean().optional(),
  path: CodePathSchema,
  previousPath: CodePathSchema.optional(),
  status: z.enum(['modified', 'added', 'deleted', 'renamed']),
  added: z.int().nonnegative(),
  removed: z.int().nonnegative(),
});
const line = z.strictObject({
  kind: z.enum(['add', 'del', 'context']),
  oldNumber: z.int().positive().optional(),
  newNumber: z.int().positive().optional(),
  content: z.string().max(1048576),
});
export const DiffFileSchema = FileStatSchema.extend({
  language: z.string().max(128),
  binary: z.boolean().optional(),
  truncated: z.boolean().optional(),
  hunks: z
    .array(z.strictObject({ header: z.string().max(4096), lines: z.array(line).max(100000) }))
    .max(5000),
}).refine((file) => !file.binary || file.hunks.length === 0);
export const SourceControlStateSchema = z.strictObject({
  worktreeId: idSchema('wtr'),
  branch: CodeLabelSchema,
  baseBranch: CodeLabelSchema,
  ahead: z.int().nonnegative(),
  behind: z.int().nonnegative(),
  pushed: z.boolean().optional(),
  changes: z
    .array(
      FileStatSchema.extend({
        staged: z.boolean(),
        status: z.enum([...FileStatSchema.shape.status.options, 'untracked', 'conflicted']),
      }),
    )
    .max(10000),
  recentCommits: z.array(GitCommitSchema).max(3),
  notes: z.array(DiffNoteSchema).max(10000),
  truncated: z.boolean(),
  polling: z.boolean().optional(),
});
export const StashSchema = z.strictObject({
  index: z.int().nonnegative(),
  message: z.string().max(65536),
  at: z.iso.datetime(),
  files: z.int().nonnegative(),
});
export type GitOid = z.infer<typeof GitOidSchema>;
export type RepoView = z.infer<typeof RepoSchema>;
export type WorktreeView = z.infer<typeof WorktreeSchema>;
export type GitProfileView = z.infer<typeof GitProfileSchema>;
export type DiffNoteView = z.infer<typeof DiffNoteSchema>;
export type RepoDetails = z.infer<typeof RepoDetailsSchema>;
export type PlainFolder = z.infer<typeof PlainFolderSchema>;
export type TrustPreview = z.infer<typeof TrustPreviewSchema>;
export type SourceControlView = z.infer<typeof SourceControlStateSchema>;
export type ForgeStatus = z.infer<typeof ForgeStatusSchema>;
