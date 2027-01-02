import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  CodeHostSchema,
  CodeLabelSchema as label,
  CodePathSchema as path,
  DiffFileSchema,
  DiffNoteSchema,
  GitCommitSchema,
  GitOidSchema,
  GitProfileInputSchema,
  GitProfileSchema,
  GitProfilesSchema,
  InlineCommentShape,
  NoteScopeSchema as scope,
  RepoDetailsSchema,
  RepoSchema,
  SourceControlStateSchema,
  StashSchema,
  WorktreeNameSchema,
  WorktreeSchema,
} from '../entities/code';
import { Sha256Schema } from '../entities/uploads';
import { idSchema } from '../schemas/ids';
import { PathGrantSchema } from '../schemas/path-grant';
import {
  commandInput,
  commandResult,
  CursorSchema,
  IdempotencyKeySchema,
  OkResultSchema,
  OkSchema,
  page,
} from './common';
import { forgeContract } from './forge';
import { terminalContract } from './terminals';

const repoId = idSchema('rep');
const worktreeId = idSchema('wtr');
const agentId = idSchema('agt');
const hostId = idSchema('hst').optional();
const id = idSchema('gpr');
const number = z.int().positive();
const cursor = CursorSchema.optional();
const limit = number.max(100).optional();
const tree = z.strictObject({ worktreeId });
const repo = commandResult(RepoSchema);
const state = commandResult(SourceControlStateSchema);
const paths = commandInput({ worktreeId, paths: z.array(path).min(1).max(5000) });
const origin = z.union([
  z.strictObject({ ref: label }),
  z.strictObject({ missing: worktreeId }),
  z.strictObject({ issue: number }),
  z.strictObject({ pull: number }),
  z.strictObject({ checkpoint: z.string().min(1).max(512) }),
]);
const scripts = commandInput({
  repoId,
  setupHash: Sha256Schema.optional(),
  archiveHash: Sha256Schema.optional(),
}).refine((input) => input.setupHash !== undefined || input.archiveHash !== undefined);
const role = agentId.nullish();
const project = commandInput({
  repoId,
  gitProfileId: id.nullish(),
  reviewerAgentId: role,
  ciAgentId: role,
  remoteName: label.optional(),
  cleanup: z.strictObject({ worktreeId, keep: z.boolean() }).optional(),
}).refine(({ gitProfileId, reviewerAgentId, ciAgentId, remoteName, cleanup }) =>
  [gitProfileId, reviewerAgentId, ciAgentId, remoteName, cleanup].some((v) => v !== undefined),
);
const message = z.string().max(65536);
const write = { worktreeId, idempotencyKey: IdempotencyKeySchema };
const profile = commandResult(GitProfileSchema);
const profiles = commandResult(GitProfilesSchema);
const snapshotToken = z.string().min(22).max(128);

/**
 * A folder of a host, where no dialog of this computer can give a grant (R4856). It is absolute or
 * starts at the home, so it never reads as a grant.
 */
const HostFolderSchema = z
  .string()
  .min(1)
  .max(4_096)
  .regex(/^(?:[/~]|[A-Za-z]:[\\/])/);

export const codeContract = {
  listHosts: oc.input(z.strictObject({})).output(z.array(CodeHostSchema).max(500)),
  listRepos: oc.input(z.strictObject({ cursor, limit })).output(page(RepoSchema, 100)),
  getRepo: oc
    .input(z.strictObject({ repoId, preview: z.boolean().optional() }))
    .output(RepoDetailsSchema),
  sourceControl: oc.input(tree).output(SourceControlStateSchema),
  diff: oc
    .input(
      tree.extend({ path, staged: z.boolean(), contextLines: z.int().min(0).max(1000).optional() }),
    )
    .output(DiffFileSchema),
  log: oc.input(tree.extend({ cursor, limit })).output(page(GitCommitSchema, 100)),
  stashList: oc.input(tree).output(z.array(StashSchema).max(100)),
  listNotes: oc.input(z.strictObject({ scope })).output(z.array(DiffNoteSchema).max(10000)),
  listGitProfiles: oc
    .input(z.strictObject({}))
    .output(
      z.strictObject({ profiles: GitProfilesSchema, usage: z.record(id, z.int().nonnegative()) }),
    ),
  addProject: oc
    .input(
      z.union([
        commandInput({ hostId, path: PathGrantSchema }),
        commandInput({ hostId, cloneUrl: z.string().min(1).max(8192), into: PathGrantSchema }),
        commandInput({ hostId: idSchema('hst'), path: HostFolderSchema }),
      ]),
    )
    .output(repo),
  /** `git init` in a project without Git, and nothing else. */
  startGit: oc.input(commandInput({ repoId })).output(repo),
  trustProject: oc.input(commandInput({ repoId, reviewHash: Sha256Schema })).output(repo),
  confirmGitConfig: oc.input(commandInput({ repoId, gitConfigHash: Sha256Schema })).output(repo),
  removeProject: oc.input(commandInput({ repoId })).output(OkResultSchema),
  updateProject: oc.input(project).output(repo),
  createWorktree: oc
    .input(
      commandInput({
        repoId,
        from: origin,
        name: WorktreeNameSchema.optional(),
        agentId: agentId.optional(),
        taskId: idSchema('tsk').optional(),
      }).refine(
        (i) =>
          !('missing' in i.from) ||
          (i.name === undefined && i.agentId === undefined && i.taskId === undefined),
      ),
    )
    .output(commandResult(WorktreeSchema)),
  removeWorktree: oc
    .input(
      commandInput({
        worktreeId,
        force: z.boolean().optional(),
        deleteBranch: z.boolean().optional(),
      }),
    )
    .output(OkResultSchema),
  approveScripts: oc.input(scripts).output(repo),
  runWorktreeScript: oc
    .input(commandInput({ worktreeId, kind: z.enum(['setup', 'archive']) }))
    .output(commandResult(z.strictObject({ terminalId: idSchema('trm') }))),
  fetch: oc.input(commandInput({ repoId })).output(OkResultSchema),
  stage: oc.input(paths).output(state),
  unstage: oc.input(paths).output(state),
  discard: oc.input(paths).output(state),
  commit: oc
    .input(
      z.strictObject({
        ...write,
        message,
        amend: z.boolean().optional(),
        push: z.boolean().optional(),
      }),
    )
    .output(commandResult(z.strictObject({ sha: GitOidSchema, state: SourceControlStateSchema }))),
  stash: oc.input(commandInput({ worktreeId, message: message.optional() })).output(state),
  stashPop: oc.input(commandInput({ worktreeId, index: z.int().nonnegative() })).output(state),
  push: oc
    .input(z.strictObject({ ...write, forceWithLease: z.boolean().optional() }))
    .output(commandResult(OkSchema.extend({ upstream: label }))),
  openInEditor: oc
    .input(commandInput({ worktreeId, path, line: number.optional() }))
    .output(commandResult(OkSchema.extend({ revealed: z.boolean() }))),
  addNote: oc
    .input(commandInput({ scope, ...InlineCommentShape }))
    .output(commandResult(DiffNoteSchema)),
  deleteNote: oc.input(commandInput({ id: idSchema('rvn') })).output(OkResultSchema),
  sendNotes: oc
    .input(commandInput({ scope, noteIds: z.array(idSchema('rvn')).min(1).max(10000) }))
    .output(commandResult(z.strictObject({ sessionId: idSchema('ses') }))),
  createGitProfile: oc.input(commandInput(GitProfileInputSchema.shape)).output(profile),
  updateGitProfile: oc
    .input(
      commandInput({
        id,
        patch: GitProfileInputSchema.partial().refine((value) => Object.keys(value).length > 0),
      }),
    )
    .output(profile),
  setDefaultGitProfile: oc.input(commandInput({ id })).output(profiles),
  removeGitProfile: oc.input(commandInput({ id, moveTo: id.optional() })).output(
    commandResult(
      z.strictObject({
        profiles: GitProfilesSchema,
        movedRepoIds: z.array(repoId).max(200),
        snapshotToken,
      }),
    ),
  ),
  restoreGitProfiles: oc.input(commandInput({ snapshotToken })).output(profiles),
  ...forgeContract,
  ...terminalContract,
};
