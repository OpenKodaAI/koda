# L20 — Code: projects, git, worktrees, forges, terminals

Milestone M6. Module `src/core/code`. Depends on L01 (child processes, PTY host process, change
feed), L02 (storage), L03 (vault, folder trust, child env), L06 (sessions, runs, holds, rewind), L08
(git/forge/shell tools, the hardened git invocation, `Workspace` port), L09 (risk classes,
approvals, path denylist), L16 (GitHub/GitLab accounts and credentials), L17 (tasks and workflow
triggers), L18 (event catalogue), L24 (remote principals), L24b (hosts). Feeds L22 (branch, CI,
terminals, ports, sync jobs) and L25 (search).

## 1. Purpose and scope

Covers projects (trusted folders, with or without a Git repository), git through the system binary (SHA-1 and SHA-256
repositories), worktrees, source-control state and diffs, stage/commit/push under a `GitProfile`,
the GitHub, GitLab and Bitbucket forge connectors (pull requests, reviews, checks, pipelines,
issues), the
"Fix failing checks" and "Explain failure" agent hand-offs, `reviewerAgentId`, forge polling,
persistent PTY terminals, port detection, coding sessions tied to worktrees, and the decision for
external trackers that appear in the types. Every file, git and process operation goes through the
`Workspace` port, so a project on an SSH host (L24b) behaves the same as a local one.

Does not cover: account sign-in and token storage (L16); git and forge **tools** offered to agents
and their schemas (L08; they call the commands defined here); run, queue and rewind semantics (L06;
this document provides the checkpoint primitive); task workflow rules (L17); the status bar
composition (L22); SSH transport and remote Core install (L24b); the hardened git invocation (the
`-c` overrides and environment every Koda-initiated git call uses), which is defined once in L08 and
applied here to every call (§5.1).

Screens served: sidebar projects and worktrees, Code header (Git profile picker, host chip,
worktree switcher, tabs), Changes, Pull requests (list and detail), Issues (list and drawer),
Pipelines (list and detail), Terminal, Settings → Git (profiles and global git rows), chat blocks
`diff`, `pull-request`, `ci`, `issue`.

## 2. Data model

### 2.1 `repos` (projects)

| Column                                            | Type    | Null | Default       | Notes                                                                                                                                                                                                                                |
| ------------------------------------------------- | ------- | ---- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                                              | TEXT PK | no   |               | `rep_<ulid>`                                                                                                                                                                                                                         |
| `host_id`                                         | TEXT    | yes  |               | `hst_…`; null = this machine                                                                                                                                                                                                         |
| `path`                                            | TEXT    | no   |               | realpath of the main worktree on its host                                                                                                                                                                                            |
| `name` / `owner`                                  | TEXT    | no   |               | from the forge remote, else folder name / `local`                                                                                                                                                                                    |
| `forge`                                           | TEXT    | no   | `'local'`     | `github` \| `gitlab` \| `bitbucket` \| `local` (= `Repo.host`)                                                                                                                                                                       |
| `forge_base_url`                                  | TEXT    | yes  |               | `https://github.com`, GHES or GitLab instance URL                                                                                                                                                                                    |
| `forge_project_id`                                | TEXT    | yes  |               | GitHub `owner/name`, GitLab numeric project id                                                                                                                                                                                       |
| `remote_name`                                     | TEXT    | no   | `'origin'`    | remote used for fetch/push/forge mapping                                                                                                                                                                                             |
| `object_format`                                   | TEXT    | no   |               | `sha1` \| `sha256`                                                                                                                                                                                                                   |
| `default_branch`                                  | TEXT    | no   |               | from forge, else `origin/HEAD`, else current branch                                                                                                                                                                                  |
| `git_profile_id`                                  | TEXT    | yes  |               | FK `git_profiles.id` ON DELETE SET NULL; null = follow the default                                                                                                                                                                   |
| `reviewer_agent_id`                               | TEXT    | yes  |               | FK agents ON DELETE SET NULL (§5.11)                                                                                                                                                                                                 |
| `ci_agent_id`                                     | TEXT    | yes  |               | FK agents ON DELETE SET NULL (§5.11)                                                                                                                                                                                                 |
| `git`                                             | INTEGER | no   | 1             | 0 for a folder without a Git repository, as the folder said at the last look (§5.3.1). Then `object_format`, `default_branch`, `forge` and the branches of its one worktree hold `sha1`, `HEAD` and `local`, and nobody reads them   |
| `trust`                                           | TEXT    | no   | `'untrusted'` | `untrusted` \| `trusted`; cached copy of L03 `trusted_folders` (§4.1), never set on its own                                                                                                                                          |
| `trusted_at`                                      | INTEGER | yes  |               |                                                                                                                                                                                                                                      |
| `git_review`                                      | TEXT    | yes  |               | Signed JSON pairs of redacted labels and SHA-256 digests from the last local configuration review (R2379)                                                                                                                            |
| `git_config_hash`                                 | TEXT    | yes  |               | sha256 of the repository-local configuration (`.git/config`, `config.worktree` files and files they include) + the hooks dir listing and contents at trust/last confirm (§4.1); covers every key of L08 §5.12's git program-key list |
| `setup_script_hash_ok` / `archive_script_hash_ok` | TEXT    | yes  |               | sha256 of the approved `.koda/worktree.json` script lists                                                                                                                                                                            |
| `last_fetch_at`                                   | INTEGER | yes  |               |                                                                                                                                                                                                                                      |
| `created_at` / `updated_at`                       | INTEGER | no   |               |                                                                                                                                                                                                                                      |

Indexes: `UNIQUE(IFNULL(host_id,''), path)`, `(forge, forge_project_id)`.

### 2.2 `worktrees`

| Column                                       | Type    | Null | Default      | Notes                                                                                     |
| -------------------------------------------- | ------- | ---- | ------------ | ----------------------------------------------------------------------------------------- |
| `id`                                         | TEXT PK | no   |              | `wtr_<ulid>`                                                                              |
| `repo_id`                                    | TEXT    | no   |              | FK ON DELETE CASCADE                                                                      |
| `name`                                       | TEXT    | no   |              | unique per repo, `^[a-z0-9][a-z0-9._-]{0,63}$`                                            |
| `path`                                       | TEXT    | no   |              | realpath; primary = `repos.path`                                                          |
| `branch` / `base_branch`                     | TEXT    | no   |              |                                                                                           |
| `base_sha`                                   | TEXT    | yes  |              | 40 or 64 hex chars (§5.2)                                                                 |
| `is_primary`                                 | INTEGER | no   | 0            | exactly one per repo (partial unique index)                                               |
| `origin_kind`                                | TEXT    | no   | `'ref'`      | `ref` \| `issue` \| `pull` \| `checkpoint` \| `primary`                                   |
| `origin_issue_number` / `origin_pull_number` | INTEGER | yes  |              |                                                                                           |
| `origin_pull_head`                           | TEXT    | yes  |              | `origin_kind='pull'`: `same-repo` \| `fork` (§5.4)                                        |
| `origin_checkpoint_ref`                      | TEXT    | yes  |              | `origin_kind='checkpoint'` (fork from an L06 checkpoint)                                  |
| `task_id`                                    | TEXT    | yes  |              | plain reference to `tasks.id` (L17 development link), cleared by the tasks module (R4115) |
| `state`                                      | TEXT    | no   | `'creating'` | §4.2                                                                                      |
| `setup_state`                                | TEXT    | no   | `'none'`     | `none` \| `running` \| `done` \| `failed` \| `skipped`                                    |
| `added` / `removed`                          | INTEGER | no   | 0            | cached `+/−` vs merge-base (§5.5)                                                         |
| `status_cache`                               | TEXT    | no   | `'idle'`     | `Worktree.status`, derived (§5.15)                                                        |
| `archived_at`                                | INTEGER | yes  |              |                                                                                           |
| `keep_after_merge`                           | INTEGER | no   | 0            | exclude this checkout from automatic cleanup even when merged and idle                    |
| `cleanup_resumed_at`                         | INTEGER | yes  | null         | a fresh 24-hour notice is required after resuming cleanup (R2360)                         |
| `created_at` / `updated_at`                  | INTEGER | no   |              |                                                                                           |

Indexes: `UNIQUE(repo_id, name)`, `UNIQUE(repo_id) WHERE is_primary = 1`, `(repo_id, state)`,
`(task_id)`. A worktree runs on its repo's host (`repos.host_id`, L24b); it has no host column of
its own.

### 2.3 `git_profiles`

| Column                         | Type    | Null | Default  | Notes                                                                                                    |
| ------------------------------ | ------- | ---- | -------- | -------------------------------------------------------------------------------------------------------- |
| `id`                           | TEXT PK | no   |          | `gpr_<ulid>`                                                                                             |
| `label`                        | TEXT    | no   |          | unique case-insensitively (`UNIQUE(lower(label))`)                                                       |
| `provider`                     | TEXT    | no   |          | `github` \| `gitlab` \| `bitbucket` \| `local` (§5.7)                                                    |
| `integration_account_id`       | TEXT    | yes  |          | `acc_…`; deliberately no FK, so a removed account's id stays and the UI shows "needs sign-in" (L16 §5.7) |
| `author_name` / `author_email` | TEXT    | no   |          |                                                                                                          |
| `signing_kind`                 | TEXT    | no   | `'none'` | `none` \| `ssh` \| `gpg`                                                                                 |
| `signing_key`                  | TEXT    | yes  |          | SSH: public key path or `key::ssh-…` literal; GPG: key id or fingerprint. Never private material         |
| `is_default`                   | INTEGER | no   | 0        | `UNIQUE(is_default) WHERE is_default = 1`                                                                |
| `created_at` / `updated_at`    | INTEGER | no   |          |                                                                                                          |

`GitProfile.integrationId` is the account's `integration_id`; `handle` is the account's handle,
both joined at read time.

### 2.4 Review notes, issue links, explanations

`review_notes` — notes on a worktree diff or a PR diff that are not (yet) forge comments.

| Column                            | Type                  | Null     | Notes                               |
| --------------------------------- | --------------------- | -------- | ----------------------------------- |
| `id`                              | TEXT PK               | no       | `rvn_<ulid>`                        |
| `scope`                           | TEXT                  | no       | `wtr_…` or `pr:<rep_id>#<number>`   |
| `path` / `line` / `side`          | TEXT / INTEGER / TEXT | no       | `side` = `old` \| `new`             |
| `commit_sha`                      | TEXT                  | yes      | HEAD or cached pull revision (§5.8) |
| `body`                            | TEXT                  | no       | markdown, ≤ 20 000 chars            |
| `author_kind` / `author_agent_id` | TEXT / TEXT           | no / yes | `human` \| `agent`                  |
| `sent_at` / `sent_session_id`     | INTEGER / TEXT        | yes      | set by "Send to agent"              |
| `created_at`                      | INTEGER               | no       |                                     |

Index `(scope, path)`.

For a local pull note, save the head from the current repository and account
projection when available, in the repository’s object format. Ignore an expired
binding, another account’s copy of the same pull or a bare number without an
account scope. A missing revision stays unknown (R2396, R3315).

`issue_links(repo_id TEXT, number INTEGER, task_id TEXT FK tasks, agent_id TEXT, worktree_id TEXT,
created_at INTEGER, PRIMARY KEY(repo_id, number))` — Koda-side assignment of a forge issue. A second
assignment of the same issue updates this row and reassigns the task (R4129).

`pipeline_explanations(id TEXT PK 'pxp_', repo_id, pipeline_id TEXT, job_id TEXT, agent_id,
run_id, state TEXT 'running'|'done'|'failed', summary TEXT, created_at, UNIQUE(repo_id, pipeline_id,
job_id))`.

`koda_pulls(repo_id TEXT FK ON DELETE CASCADE, number INTEGER, branch TEXT, worktree_id TEXT,
agent_id TEXT, account_id TEXT, created_at INTEGER, PRIMARY KEY(repo_id, number))` — pull requests
created through `code.createPull` (by a person or an agent run). Source of `author.kind = 'agent'`
(§5.7), of "branches and PRs created by Koda" for L17's task linking, and of the default
`deleteBranch` on merge. Durable, unlike the 90-day `events` table.

### 2.5 Forge cache

`forge_objects` — normalised forge data, one row per object, replaced on each successful fetch.

| Column                   | Type    | Null | Notes                                                                                                       |
| ------------------------ | ------- | ---- | ----------------------------------------------------------------------------------------------------------- |
| `repo_id`                | TEXT    | no   | FK ON DELETE CASCADE                                                                                        |
| `kind`                   | TEXT    | no   | `pull` \| `pull_files` \| `pull_timeline` \| `checks` \| `pipeline` \| `job` \| `issue` \| `issue_comments` |
| `key`                    | TEXT    | no   | `412`, `412@<head sha>`, pipeline id, job id …                                                              |
| `state`                  | TEXT    | yes  | open/draft/merged/closed or run status, for list filters                                                    |
| `head_sha`               | TEXT    | yes  |                                                                                                             |
| `sort_at`                | INTEGER | no   | `updatedAt` / `startedAt` for ordering                                                                      |
| `payload_json`           | TEXT    | no   | view-DTO fragment                                                                                           |
| `etag` / `last_modified` | TEXT    | yes  | conditional request validators                                                                              |
| `fetched_at`             | INTEGER | no   |                                                                                                             |

`PRIMARY KEY(repo_id, kind, key)`, index `(repo_id, kind, state, sort_at DESC)`.

`forge_sync(repo_id, resource TEXT, account_id TEXT, next_poll_at INTEGER, interval_ms INTEGER,
backoff_ms INTEGER, last_status INTEGER, last_error TEXT, rate_remaining INTEGER, rate_reset_at
INTEGER, PRIMARY KEY(repo_id, resource))` — one row per polled list or object.

### 2.6 `terminals`

| Column                          | Type    | Null     | Notes                                                                 |
| ------------------------------- | ------- | -------- | --------------------------------------------------------------------- |
| `id`                            | TEXT PK | no       | `trm_<ulid>`                                                          |
| `repo_id` / `worktree_id`       | TEXT    | yes      | where it was opened                                                   |
| `host_id`                       | TEXT    | yes      |                                                                       |
| `title`                         | TEXT    | no       | user-editable; default `<shell> · <n>`                                |
| `cwd`                           | TEXT    | no       |                                                                       |
| `shell`                         | TEXT    | no       | argv[0]                                                               |
| `kind`                          | TEXT    | no       | `user` \| `setup` \| `archive` \| `signin` (L05 runtime sign-in)      |
| `state`                         | TEXT    | no       | `starting` \| `running` \| `lost` \| `reattaching` \| `exited` (§4.3) |
| `tmux_session`                  | TEXT    | yes      | `koda-<trm id>` or a deferred close (§5.13.3), null locally           |
| `exit_code`                     | INTEGER | yes      |                                                                       |
| `scrollback_blob_id`            | TEXT    | yes      | last 2 000 lines saved on exit or Core shutdown                       |
| `cols` / `rows`                 | INTEGER | no       |                                                                       |
| `created_at` / `last_output_at` | INTEGER | no / yes |                                                                       |

Live PTY handles, output sequence numbers and detected ports are in memory only.
Sign-in terminals have no stored scrollback. Only a running host sign-in can
expose the optional `signInNotices` list to the local desktop. It carries one
`runtime.sign_in_port_busy` notice per affected port, up to the 32 listeners
watched by that terminal. Notice changes invalidate that view without persisting
the notice, the command or terminal output (R3275). Removing a worktree clears its
reference on terminals and conversations. Pull authorship and conversation
history survive. A pipeline-wide explanation has no job id and a separate
unique index per repository and pipeline. M7 adds issue links when tasks exist and
keeps `worktrees.task_id` a plain reference (R4115). M10 adds the host keys (R2349).

## 3. Contract

Principal shorthand: **L** local-only, **R** remote-allowed, **A** remote-with-approval (a
`remote_call` approval answered at `local-desktop`, or on the device with biometric confirmation
where the user opted in, R30), **D** remote-with-approval confirmable **only** at `local-desktop`
(no device opt-in; edge#2). A `device:` principal calling an **L** procedure gets `rpc.forbidden`
with `params.reason = 'local_only'` (L01 §5.9, R33). `repoId` errors: `code.repo_not_found`; `worktreeId` errors:
`code.worktree_not_found`. When resolving a primary checkout, distinguish an unknown
repository from a registered one with no primary worktree before starting Git (R3289).
Any user- or agent-supplied ref, branch, path, remote or URL is
validated per §5.1 (`git.invalid_ref`, `git.url_refused`).

At the local boundary `path` and `into` in `addProject` are single-use folder
grants (L03 §5.8). A preview is local-only and includes the canonical path, redacted
configuration and hooks, script previews, `gitConfigHash` and `reviewHash`. Recompute
the review digest over the actual realpath and reviewed inputs before granting trust.
The public repo carries its own project roles, trust, object format and selected remote.
A git profile joins the public handle and integration at read time. Accept only the
editable fields as input. A removal returns the undo token to the same client.

Use the L01 frame union for streams. The snapshot value contains the terminal
sequence. Output frames use a sequence cursor and job logs use byte offsets.
The wire views in `src/contracts/entities/{code,forge,terminals}.ts` omit eager
diffs and PR files. The renderer can assemble older presentation types from these
and the separately paged detail requests during migration.

### 3.1 Queries

| Name                   | Input                                                                       | Output                                                                                    | P                | Errors                 |
| ---------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------- | ---------------------- |
| `code.listHosts`       | `{}`                                                                        | `Host[]` (this machine + L24b hosts)                                                      | R                |                        |
| `code.listRepos`       | `{ cursor?, limit≤100 }`                                                    | page of `Repo` (worktrees embedded, ≤ 50 per repo)                                        | R                |                        |
| `code.getRepo`         | `{ repoId, preview? }`                                                      | `Repo` + `{ forgeStatus, preview?, folder? }`                                             | R, L for preview |                        |
| `code.sourceControl`   | `{ worktreeId }`                                                            | `SourceControlState` without `diffs` (§9)                                                 | R                | `git.not_a_repository` |
| `code.diff`            | `{ worktreeId, path, staged, contextLines? = 3 }`                           | `DiffFile` (+ `binary`, `truncated`)                                                      | R                | `git.path_not_changed` |
| `code.log`             | `{ worktreeId, cursor?, limit≤100 }`                                        | page of `{ sha, message, author, at }`                                                    | R                |                        |
| `code.stashList`       | `{ worktreeId }`                                                            | `{ index, message, at, files }[]` (≤ 100)                                                 | R                |                        |
| `code.listNotes`       | `{ scope }`                                                                 | `DiffNote[]`                                                                              | R                |                        |
| `code.listPulls`       | `{ repoId, state: 'open'\|'draft'\|'merged'\|'closed', cursor? }` or §5.8.1 | page of `PullRequest` summaries (no `files`, ≤ 3 `comments`)                              | R                | `forge.unavailable`    |
| `code.getPull`         | `{ repoId, number }`                                                        | `PullRequest` without `files`; `comments` first page                                      | R                | `forge.not_found`      |
| `code.pullFiles`       | `{ repoId, number, cursor? }`                                               | page of `{ path, status, added, removed }`                                                | R                |                        |
| `code.pullDiff`        | `{ repoId, number, path }`                                                  | `DiffFile`                                                                                | R                |                        |
| `code.pullTimeline`    | `{ repoId, number, cursor? }`                                               | page of `ReviewComment` (threads with replies)                                            | R                |                        |
| `code.listIssues`      | `{ repoId, state?, cursor? }`                                               | page of `Issue` (comments omitted)                                                        | R                |                        |
| `code.getIssue`        | `{ repoId, number }`                                                        | `Issue` with first 50 comments                                                            | R                |                        |
| `code.listPipelines`   | `{ repoId, branch?, cursor? }`                                              | page of `Pipeline` (jobs without logs)                                                    | R                |                        |
| `code.getPipeline`     | `{ repoId, pipelineId }`                                                    | `Pipeline` (job `log` = last 64 KiB tail when available)                                  | R                |                        |
| `code.listTerminals`   | `{ worktreeId? }`                                                           | `TerminalView[]`                                                                          | R                |                        |
| `code.listGitProfiles` | `{}`                                                                        | `GitProfile[]` + `usage: Record<id, number>` + per profile `accountState`                 | R                |                        |
| `code.forgeStatus`     | `{ repoId }`                                                                | `{ account?, state: 'ok'\|'no-account'\|'expired'\|'rate-limited'\|'offline', resetAt? }` | R                |                        |

### 3.2 Commands — projects, worktrees, git

| Name                               | Input                                                                                                                                                                             | Output                                                                                                                                                                                              | P                                  | Errors                                                                                                                                                                                                                                             |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code.addProject`                  | `{ path }` (the grant of a folder that a person chose in a dialog of the desktop), `{ hostId, path }` (a typed path, only on an SSH host, R4856) or `{ hostId?, cloneUrl, into }` | `Repo` (untrusted)                                                                                                                                                                                  | L                                  | `folder.forbidden`, `git.version_too_old`, `code.path_denied`, `git.clone_failed`, `git.url_refused`                                                                                                                                               |
| `code.startGit`                    | `{ repoId }` of a project with `git: false`                                                                                                                                       | `Repo`                                                                                                                                                                                              | L                                  | `code.path_denied` when `folder.canStartGit` is false, `git.version_too_old`, `git.command_failed`                                                                                                                                                 |
| `code.trustProject`                | `{ repoId, reviewHash }`                                                                                                                                                          | `Repo`                                                                                                                                                                                              | L                                  | `vault.locked`, `vault.unavailable` (the trust is a covered write, L03 §5.13–§5.14)                                                                                                                                                                |
| `code.confirmGitConfig`            | `{ repoId, gitConfigHash }` (re-confirm after `.git/config` or hooks changed)                                                                                                     | `Repo`                                                                                                                                                                                              | L                                  | `code.hash_stale`                                                                                                                                                                                                                                  |
| `code.removeProject`               | `{ repoId }`                                                                                                                                                                      | `{ ok }` — forgets it; never deletes files                                                                                                                                                          | L                                  | `code.worktrees_active`                                                                                                                                                                                                                            |
| `code.updateProject`               | `{ repoId, gitProfileId?: ID\|null, reviewerAgentId?, ciAgentId?, remoteName? }`                                                                                                  | `Repo`                                                                                                                                                                                              | gitProfile/agents: A; remote: L    | `git.profile_incompatible`                                                                                                                                                                                                                         |
| `code.createWorktree`              | `{ repoId, from: {ref} \| {issue: number} \| {pull: number} \| {checkpoint: ref} \| {missing: worktreeId}, name?, agentId?, taskId? }`                                            | `Worktree` (after setup)                                                                                                                                                                            | A                                  | `worktree.name_taken`, `git.ref_not_found`, `git.invalid_ref`, `worktree.limit`, `forge.pr_head_mismatch`                                                                                                                                          |
| `code.removeWorktree`              | `{ worktreeId, force?, deleteBranch? }`                                                                                                                                           | `{ ok }`                                                                                                                                                                                            | A                                  | `worktree.dirty`, `worktree.primary`, `worktree.sessions_running`                                                                                                                                                                                  |
| `code.approveScripts`              | `{ repoId, setupHash?, archiveHash? }`                                                                                                                                            | `Repo`                                                                                                                                                                                              | L                                  | `code.hash_stale`                                                                                                                                                                                                                                  |
| `code.runWorktreeScript`           | `{ worktreeId, kind: 'setup'\|'archive' }`                                                                                                                                        | `{ terminalId }`                                                                                                                                                                                    | A                                  | `code.script_not_approved`                                                                                                                                                                                                                         |
| `code.fetch`                       | `{ repoId }`                                                                                                                                                                      | `{ ok }`                                                                                                                                                                                            | R                                  | `git.auth_failed`, `git.ssh_auth_failed`, `git.credential_host_mismatch`, `git.network`, `git.url_refused`, `code.git_config_changed`                                                                                                              |
| `code.stage` / `code.unstage`      | `{ worktreeId, paths[] }` (≤ 5 000)                                                                                                                                               | `SourceControlState`                                                                                                                                                                                | R                                  | `git.index_locked`                                                                                                                                                                                                                                 |
| `code.discard`                     | `{ worktreeId, paths[] }`                                                                                                                                                         | `SourceControlState`                                                                                                                                                                                | A                                  |                                                                                                                                                                                                                                                    |
| `code.commit`                      | `{ worktreeId, message, amend?, push?, idempotencyKey }`                                                                                                                          | `{ sha, state }`                                                                                                                                                                                    | A                                  | `git.nothing_staged`, `git.empty_message`, `git.hook_failed`, `git.signing_failed`, `git.identity_missing`, `code.git_config_changed`                                                                                                              |
| `code.stash`                       | `{ worktreeId, message? }`                                                                                                                                                        | `SourceControlState`                                                                                                                                                                                | A                                  |                                                                                                                                                                                                                                                    |
| `code.stashPop`                    | `{ worktreeId, index }`                                                                                                                                                           | `SourceControlState`                                                                                                                                                                                | A                                  | `git.stash_conflict` (stash kept), `git.stash_not_found`                                                                                                                                                                                           |
| `code.push`                        | `{ worktreeId, forceWithLease?, idempotencyKey }`                                                                                                                                 | `{ ok, upstream }`                                                                                                                                                                                  | A                                  | `git.auth_failed`, `git.ssh_auth_failed`, `git.credential_host_mismatch`, `git.rejected_non_fast_forward`, `git.protected_branch`, `git.profile_incompatible`, `git.url_refused`, `git.lfs_missing`, `git.pr_from_fork`, `code.git_config_changed` |
| `code.openInEditor`                | `{ worktreeId, path, line? }`                                                                                                                                                     | `{ ok, revealed: boolean }` — opens the file with the OS default app (`os.openPath`, L01), except an executable file, which is revealed (`os.showItemInFolder`) and never opened (§5.5 "Open file") | L                                  | `code.path_denied` (`params.reason = 'host'` for a worktree on a host)                                                                                                                                                                             |
| `code.cloneOnHost`                 | defined in L24b §3 (`{ hostId, url, dir?, gitProfileId? }`); this module serves it with §5.1's URL and argument rules and the hardened clone                                      | `Repo` (untrusted)                                                                                                                                                                                  | per L24b §3 (remote-with-approval) | per L24b §3; §5.1 errors                                                                                                                                                                                                                           |
| `code.addNote` / `code.deleteNote` | `{ scope, path, line, side, body }` / `{ id }`                                                                                                                                    | `DiffNote` / `{ ok }`                                                                                                                                                                               | R                                  |                                                                                                                                                                                                                                                    |
| `code.sendNotes`                   | `{ scope, noteIds[] }`                                                                                                                                                            | `{ sessionId }`                                                                                                                                                                                     | R (scope `chat`)                   | `code.no_session` (none to send to and no agent)                                                                                                                                                                                                   |

Optional display fields (R2376) never grant permission for an action.

- `TrustPreview.changedKeys` lists changed, added or removed configuration
  keys and hook names. Preserve duplicate key order and compare hook mode
  and content. Omit it without a verified prior comparison or when more
  than 5,000 observations would be needed. Sign the comparison record with
  the project grant. Keep individual value digests in the Core (R2379).
- `FileStat.revealOnly` reports the observed file policy. Check the file
  again when the user requests an open. The list uses available status
  metadata, filename and already-read bytes. The local diff inspects the
  current file header too. An absent hint never authorizes execution (R2378).
- `IssueSummary.url` and `PipelineSummary.workflowUrl` link to the
  corresponding HTTPS resource on the configured forge. Never send an
  authenticated download URL to the renderer.
- Issue and pull summaries may include a measured `commentCount`. Unknown
  totals stay null or absent even when a page contains comments.
  `PullSummary.fixAgentId` describes the current suggestion. Resolve it
  again before dispatch unless the user chose an agent.
- Jobs may include bounded `steps` with a name and status while logs
  are unavailable. Use the actual step states returned for that job. For
  GitHub, link the workflow file at the run commit only when its path
  passes the same validation as stage inference. Build issue links from
  the configured host and repository. A complete conversation read
  counts its threads and replies before the display window is cut (R2380).

Core-internal ports (not RPC procedures):

Project and forge services split the typed Code namespace with the terminal service.
Use `ProjectGit` for Core-built commands, review digests, validation and bounded
output. The engine's checkpoint port binds tree comparisons and restore to the
worktree id. Supply the end tree during restore so the writer can check the
conflict against the current files under the same reservation. Forge and
sign-in commands use dedicated internal ports (R2350).

A restore that overwrites conflicts carries L06's expected conflict digest
to the writer for a final comparison. Ordinary lookup, session creation
and approved setup or archive scripts each use their own worktree checks.
Only an explicit execute-class commit can request repository hooks.
Its caller also supplies the reviewed configuration digest (R2358).

| Port                                                                                            | Used by   | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createCheckpoint(worktreeId, { sessionId, label: 'run-start'\|'run-end', deadlineMs = 2000 })` | L06       | `{ ref, treeSha, skipped: { path, size\|null }[] }` (§5.6); past the deadline aborts and throws `code.checkpoint_timeout` (L06 maps it to `rewind.no_checkpoint`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `changedPaths(fromTreeSha, toTreeSha)`                                                          | L06       | paths that differ between two trees (`diff-tree -r --name-only -z`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `restoreCheckpoint(ref, { paths, force })`                                                      | L06       | returns the paths actually restored from the eligible delta. A new path can be deleted only if it was present at run end and absent from both the start tree and its exclusion record. A force confirmation cannot override an exclusion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `createBranch(repoId, name, startRef)`                                                          | L17       | `git branch -- <name> <start>` without checkout; validated per §5.1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `terminals.spawnForSignIn({ argv, env, cwd, hostId?, prefill? })`                               | L05, L24b | opens a visible terminal of kind `signin` — local, or on `hostId` through that host's `Workspace` (L24b §5.31) — running `argv` directly (no login shell); with `prefill` (`runtimes.openInstaller`) it instead opens the user's login shell with the text typed into the input line but **not executed**, so the user reviews and presses Enter. Both run in `cwd` with the L03 §5.5 sign-in-terminal environment (base env plus `env`, which L05 limits to the runtime's config-home variable); returns `terminalId`; the PTY's exit code is reported to the caller; closed by the user. Not an RPC: `code.createTerminal` cannot run a given command or set an environment. Called by the Core only; with `hostId` the PTY runs on that host for its CLI logins (R59, L05 §5.14.6) |
| `EventSource.poll(resource, etag)`                                                              | L18       | `{ events, etag, nextPollAfter }` for the forge resources of L18 §5.7, using the same `forge_sync` rows, ETags and rate limits (§5.12)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `EventSource.ingest(resource, delivery)`                                                        | L18       | maps a verified GitHub, GitLab or Bitbucket webhook delivery to the same forge events and dedup keys as polling, updates `forge_objects`, and drops an occurrence already emitted from either path (§5.12)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `EventSource.registerHook / updateHook / removeHook(resource, { url, secretRef, events })`      | L18       | with `secretRef` as a `secret://` reference, creates, updates or deletes the repository/project webhook through the account when its token may manage hooks; otherwise `forge.hook_permission` and L18 shows the manual steps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SearchSource.document(kind: 'repo' \| 'pull', entityId)`                                       | L25       | `{ title, body, keywords }` for the L25 `search` consumer (repo: name, owner, path; pull: title, number, branch), or `null` when gone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `readOnlyRepo.sync({ url, dir, ref?, accountId? })`                                             | L13       | clone or fetch of a knowledge repository with this module's URL and ref validation (§5.1), L08 §5.12's hardened invocation, `--no-recurse-submodules`, `-c protocol.file.allow=user`; HTTPS credentials through §5.6's helper                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### 3.3 Commands — Git profiles

| Name                        | Input                                  | Output                                      | P   | Errors                                                                               |
| --------------------------- | -------------------------------------- | ------------------------------------------- | --- | ------------------------------------------------------------------------------------ |
| `code.createGitProfile`     | `GitProfileInput`                      | `GitProfile` (first becomes default)        | L   | `profile.invalid` with `issues: GitProfileIssue[]` (same rules as `validateProfile`) |
| `code.updateGitProfile`     | `{ id, patch }`                        | `GitProfile`                                | L   | same                                                                                 |
| `code.setDefaultGitProfile` | `{ id }`                               | `GitProfile[]`                              | L   |                                                                                      |
| `code.removeGitProfile`     | `{ id, moveTo? }`                      | `{ profiles, movedRepoIds, snapshotToken }` | L   |                                                                                      |
| `code.restoreGitProfiles`   | `{ snapshotToken }` (Undo within 30 s) | `GitProfile[]`                              | L   | `profile.undo_expired`                                                               |

### 3.4 Commands — forge

| Name                       | Input                                                                                                           | Output                   | P                | Errors                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------ | ---------------- | ----------------------------------------------------------------------- |
| `code.createPull`          | `{ worktreeId, title, body, draft?, base? }`                                                                    | `PullRequest`            | A                | `forge.*`, `git.not_pushed`                                             |
| `code.updatePull`          | `{ repoId, number, title?, body?, ready?, state?: 'closed' \| 'open' }` (`state` closes or reopens the PR)      | `PullRequest`            | A                |                                                                         |
| `code.submitReview`        | `{ repoId, number, action: 'comment'\|'approve'\|'request-changes', body?, notes?: noteIds[] }`                 | `PullRequest`            | A                | `forge.cannot_review_own`                                               |
| `code.addReviewComment`    | `{ repoId, number, path, line, side, body }`                                                                    | `ReviewComment`          | A                | `forge.line_outdated`                                                   |
| `code.replyThread`         | `{ repoId, number, threadId, body }`                                                                            | `ReviewComment`          | A                |                                                                         |
| `code.resolveThread`       | `{ repoId, number, threadId, resolved }`                                                                        | `ReviewComment`          | A                |                                                                         |
| `code.sendCommentsToAgent` | `{ repoId, number, commentIds[] }`                                                                              | `{ sessionId }`          | R (scope `chat`) | `code.no_session`                                                       |
| `code.requestReview`       | `{ repoId, number, reviewer: {login} \| {agentId} }`                                                            | `PullRequest`            | A                |                                                                         |
| `code.merge`               | `{ repoId, number, method: 'squash'\|'merge'\|'rebase', expectedHeadSha, deleteBranch?, acceptNonAtomicHead? }` | `PullRequest`            | A                | `forge.not_mergeable`, `forge.method_not_allowed`, `forge.head_changed` |
| `code.deleteMergedBranch`  | `{ repoId, number, expectedSourceBranch, expectedHeadSha, acceptNonAtomicHead: true }`                          | `{ ok }`                 | L                | `forge.not_mergeable`, `forge.head_changed`, `forge.action_unsupported` |
| `code.setAutoMerge`        | `{ repoId, number, enabled, method }`                                                                           | `PullRequest`            | A                | `forge.auto_merge_disabled`                                             |
| `code.rerunChecks`         | `{ repoId, ids: string[], failedOnly? }` (check, job or pipeline ids)                                           | `{ ok }`                 | A                | `forge.action_unsupported`                                              |
| `code.cancelPipeline`      | `{ repoId, pipelineId }`                                                                                        | `{ ok }`                 | A                |                                                                         |
| `code.dispatchWorkflow`    | `{ repoId, workflow, ref, inputs? }`                                                                            | `{ ok }`                 | A                | `forge.action_unsupported`                                              |
| `code.fixChecks`           | `{ repoId, number?, pipelineId?, checkIds[], agentId? }`                                                        | `{ sessionId, runId }`   | A                | `code.no_agent`                                                         |
| `code.explainFailure`      | `{ repoId, pipelineId, jobId? }`                                                                                | `{ explanationId }`      | R (scope `chat`) | `code.no_agent`, `forge.log_unavailable`                                |
| `code.assignIssue`         | `{ repoId, number, agentId }`                                                                                   | `{ taskId, worktreeId }` | A                |                                                                         |
| `code.refreshForge`        | `{ repoId, resource? }`                                                                                         | `{ ok }`                 | R                |                                                                         |

### 3.5 Commands and streams — terminals

| Name                                                               | Input                                         | Output                                                                                                                                  | P                                                                                                                                                                                                       | Errors                                       |
| ------------------------------------------------------------------ | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `code.createTerminal`                                              | `{ worktreeId? , repoId?, cwd?, cols, rows }` | `TerminalView`                                                                                                                          | D, desktop-confirm only (L24 §3.4: no on-device biometric answer, one approval per call)                                                                                                                | `terminal.limit`, `terminal.spawn_failed`    |
| `code.restartTerminal`                                             | `{ id }`                                      | `TerminalView`                                                                                                                          | D, desktop-confirm only (L24 §3.4: no on-device biometric answer, one approval per call)                                                                                                                | `rpc.invalid_input`, `terminal.spawn_failed` |
| `code.writeTerminal`                                               | `{ id, data }` (≤ 64 KiB UTF-8)               | `{ ok }`                                                                                                                                | D, desktop-confirm only (L24 §3.4); answering its `remote_call` at the desktop creates the in-memory remote-input grant of L24 §3.4 `(deviceId, terminalId)`, 8 h, so later writes under it do not park | `terminal.exited`, `terminal.lost`           |
| `code.resizeTerminal`                                              | `{ id, cols 2–1000, rows 1–500 }`             | `{ ok }`                                                                                                                                | R                                                                                                                                                                                                       |                                              |
| `code.renameTerminal` / `code.killTerminal` / `code.closeTerminal` | `{ id, title? }`                              | `{ ok }`                                                                                                                                | R / A / `accessFor` (L01 §3.2): R when the terminal is `exited`, else A (closing a running terminal kills it)                                                                                           |                                              |
| stream `code.attachTerminal`                                       | `{ id, after?: seq, generation?: seq }`       | first `{ kind: 'snapshot', seq, data }` (serialised screen + scrollback) then `{ kind: 'output', seq, data }`, `{ kind: 'exit', code }` | R                                                                                                                                                                                                       |                                              |
| stream `code.jobLog`                                               | `{ repoId, jobId, after?: byteOffset }`       | `{ offset, text }` chunks; `{ done }`                                                                                                   | R                                                                                                                                                                                                       | `forge.log_unavailable`                      |
| stream `code.explanation`                                          | `{ explanationId }`                           | `{ state, summaryDelta? }`                                                                                                              | R                                                                                                                                                                                                       |                                              |

### 3.6 Events

Change-feed topics: `repos`, `repo:<id>`, `worktrees`, `worktree:<id>`, `git-profiles`,
`terminal:<id>`, `pulls`, `issues`, `pipelines`. The last three are collections. A changed
forge record carries the repository id and object key, separated by `#`. Each query watches
its collection as well as the repository and its account selection (R3250). The project list
also watches `integrations`, which decide the pull and checks of each worktree (R4053).

**Persisted** domain events use the names of the L18 §2.6 catalogue (the single list of names and
of what is stored, R44). Payload: `{ repoId, number?, branch?, headSha?, state?, draft?,
reviewDecision?, worktreeId?, agentId?, createdByKoda, authorLogin? }` plus the dedup key
(`createdByKoda` from `koda_pulls` or a branch Koda created; `authorLogin` = the forge login of the
PR or issue author, on every `pr.*` and `issue.*` event). Per event, additionally:
`pr.review_requested` carries `reviewer` (the requested login, or `team:<slug>` for a team);
`pr.review_submitted` carries `reviewId` (the forge's review id) and the reviewer's `reviewer`;
`pr.opened` and `pr.updated` carry `additions` and `deletions` (the PR's line counts from the forge,
`null` when the forge does not report them). L17 uses these for task linking (L17 §5.5) and its
dedup keys (L17 §4.1).

| Event                            | Emitted when                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `git.branch_created`             | Koda creates a branch (worktree, `createBranch`)                                                     |
| `pr.opened`                      | a PR first appears in the cache or is created by `createPull` (with `draft`)                         |
| `pr.ready_for_review`            | draft → ready                                                                                        |
| `pr.review_requested`            | a reviewer is added                                                                                  |
| `pr.review_submitted`            | a review appears (`state`: approved, changes_requested, commented; `reviewDecision`)                 |
| `pr.updated`                     | head SHA, title, base or draft flag changes                                                          |
| `checks.completed`               | the combined check state of a head SHA becomes final (`passing` or `failing`)                        |
| `pr.merged` / `pr.closed`        | the PR is merged / closed without merge                                                              |
| `issue.opened` / `issue.updated` | an issue first appears / its state, labels or assignees change                                       |
| `release.published`              | a release appears (polled only while an enabled L18 trigger needs it)                                |
| `pipeline.failed`                | a pipeline or workflow run ends failed                                                               |
| `worktree.setup_failed`          | a worktree's setup script exits non-zero (§5.4; inbox)                                               |
| `worktree.cleanup_scheduled`     | an automatic cleanup is scheduled (§5.4; inbox)                                                      |
| `repo.added` / `repo.removed`    | `code.addProject` / `code.removeProject` (stored because L25's durable `search` consumer reads them) |

These feed L17 (`task-dev`, `task-rules`), L18 triggers and the inbox. Each forge event carries a
dedup key `<repo>:<kind>:<number>:<suffix>` built from vendor values only (R88), with one suffix per
event below. This table is the only definition: polling and webhook ingest (§5.12) build the same
key, a re-poll never re-emits, an occurrence already emitted by either path is dropped, and L17
§2.2 `dedup_key` and L18 §5.7.3 link here.

| Event                 | Suffix                                           |
| --------------------- | ------------------------------------------------ |
| `pr.opened`           | `created`                                        |
| `pr.updated`          | `<head sha>:<updated_at>`                        |
| `pr.ready_for_review` | `<state>:<updated_at>`                           |
| `pr.merged`           | `<state>:<updated_at>`                           |
| `pr.closed`           | `<state>:<updated_at>`                           |
| `pr.review_requested` | `<reviewer>:<updated_at>`                        |
| `pr.review_submitted` | `<review id>`                                    |
| `checks.completed`    | `<head sha>:<state>:<latest check completed_at>` |
| `issue.opened`        | `created`                                        |
| `issue.updated`       | `<updated_at>`                                   |
| `pipeline.failed`     | `<pipeline id>:<attempt>`                        |
| `release.published`   | `<release id>`                                   |

`<updated_at>` is the vendor's update time of the PR or issue as the API (or the webhook body's
object, re-read through the account's token where the body lacks it) reports it; for
`pipeline.failed` and `release.published`, `<number>` is the pipeline or release id. A re-run that
turns a head from failing to passing therefore emits a second `checks.completed`, and a title, base,
draft, label or assignee change emits its `pr.updated` or `issue.updated`.

**Bus-only** (not persisted): `repo.trusted`, `worktree.created`, `worktree.removed`,
`worktree.head_changed { worktreeId, head }`, `commit.created`, `branch.pushed`, `checks.updated`
(any check state change of a watched head, `state: pending·running·passing·failing`; L22, L17),
`issue.assigned`, `terminal.opened`, `terminal.exited`, `terminal.closed`, `ports.changed`
(`{ worktreeId?, hostId?, ports: { port, pid?, label, state: 'listening' | 'unavailable' }[] }`,
§5.14).

For `checks.updated`, use the cached head's checks. A failed or cancelled job
makes the live state `failing` even while another job is queued or running.
Publish `checks.completed` only after every job has finished. Refreshing a pull
summary cannot create a check transition by itself (R4028).

Consumed: `integration.account_removed`, `integration.account_expired`,
`integration.account_error` (forge state), `run.*` (worktree status), `host.connected` /
`host.disconnected` (L24b; §6), `agent.deleted`.

## 4. State machines

### 4.1 Project trust

| State       | Event                                                                                                                                                                                    | Next                                                                              | Who           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------- |
| —           | `addProject`                                                                                                                                                                             | `untrusted`                                                                       | local-desktop |
| `untrusted` | `trustProject` (dialog lists hooks, `.koda/worktree.json` scripts and every repository-local key of L08 §5.12's git program-key list — program keys and transport keys — with its value) | `trusted`; `git_config_hash` recorded                                             | local-desktop |
| `trusted`   | a folder without Git became a repository that holds only what `git init` writes (§5.3.1)                                                                                                 | `trusted` (hash updated)                                                          | system        |
| `trusted`   | the `.git` of a repository went away                                                                                                                                                     | `trusted` (the yes was for the folder)                                            | system        |
| `untrusted` | `trustProject` while the vault is not `unlocked`                                                                                                                                         | `untrusted`; refused `vault.locked` / `vault.unavailable` (L03 §5.14)             | —             |
| `untrusted` | anything that would run repo code (commit with hooks, setup script, agent session)                                                                                                       | refused `code.untrusted`                                                          | —             |
| `trusted`   | commit, push, fetch or pull (including the background `git.autoFetch`) finds the repository-local configuration or hooks differ from `git_config_hash`                                   | `trusted`, operation refused `code.git_config_changed`; the dialog shows the diff | system        |
| `trusted`   | `confirmGitConfig` with the current hash                                                                                                                                                 | `trusted` (hash updated)                                                          | local-desktop |
| any         | `removeProject`                                                                                                                                                                          | removed                                                                           | local-desktop |

`trustProject` writes the repo realpath to L03's `trusted_folders` and `repos.trust` in the same
transaction. Ordinary folder decisions use L03. For project execution,
require an exact match with the current signed project digest in that
row. A parent folder grant alone cannot approve repository programs.
Show the L03 configuration inventory and bind its digest to the review
before signing. Project removal revokes the recorded grant in the same
write as the owner change, including a locked-vault overlay (R2356).

Trust decides only whether the repository's **own code** may run (hooks, setup/archive scripts,
repository merge drivers, agent sessions) and whether Koda's credential may be used under
repository-local transport keys. It never relaxes how Koda calls git: every Koda-initiated git
call, in trusted and untrusted repos alike, uses L08 §5.12's hardened invocation, driven by its
single git program-key list (§5.1). Show matching local names with redacted values. Hash
ordered local settings and origins plus hook names, modes and contents. Bind credentials
to one HTTPS authority and path ([ADR 0137](../../adr/0137-project-git.md)). Hooks
and repository merge drivers run only through an explicit `execute`-class call inside the L09
§5.10 sandbox (the panel's commit, pull or stash pop, or an agent's `git_commit`, `git_pull` or `git_stash`
approved as `execute`, L09). In an
untrusted repository, or in a trusted one whose hash no longer matches, repository-local transport
keys (`http.*`, `remote.*.proxy`, `url.*`, `credential.*`, `core.gitProxy`) make Koda's helper give
no credential (L08 §5.12).

### 4.2 Worktree

Only normal startup begins worktree recovery and schedules maintenance. Construction,
safe mode and a failed boot leave interrupted operations alone. Start is idempotent.
MCP import reads local project paths only after checking the current signed trust
against the stored Git configuration digest (R3237).

| State      | Event                                                                        | Next                                                        |
| ---------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `creating` | fetch base (≤ 60 s; offline → local ref + warning) and `git worktree add` ok | `copying`                                                   |
| `creating` | git error                                                                    | `failed` (row kept 24 h with error, then deleted)           |
| `copying`  | shared files copied (§5.4)                                                   | `setup` if an approved setup script exists, else `ready`    |
| `setup`    | script exit 0 / non-zero / 30 min timeout                                    | `ready` / `ready` + `setup_state=failed` (inbox) / same     |
| `ready`    | `removeWorktree` on a dirty tree without `force` (checked first)             | `ready` + `worktree.dirty`; the archive script does not run |
| `ready`    | `removeWorktree` (clean, or `force`)                                         | `archiving` (archive script, ≤ 5 min) → `removing`          |
| `removing` | `git worktree remove` ok                                                     | removed (row deleted)                                       |
| `removing` | dirty without `force`                                                        | `ready` + `worktree.dirty`                                  |
| `ready`    | directory missing on disk at scan                                            | `missing` (sidebar shows it; actions: Recreate or Forget)   |
| `missing`  | Recreate / Forget                                                            | `creating` / removed                                        |

The commit button stage is not stored: it is `commitStage()` from `features/code/lib/commit-flow.ts`
evaluated on Core data (`stagedCount`, `unstagedCount`, `ahead`, `hasPullRequest`, `pushed` = branch
has an upstream and `ahead = 0`). Return `pushed` with source control when
that evidence is available. A missing observation stays unknown. An
unpublished branch can have zero local commits ahead (R2358). A configured upstream
name can outlive its tracking ref. Require the observed ahead/behind counts before
treating it as present. If the ref is gone, compare with the base as for other
unpublished branches. The button can then offer Push without suggesting that the
branch exists on the forge (R3281).

### 4.3 Terminal

| State         | Event                                                                                        | Next                                                                           |
| ------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `starting`    | PTY spawned                                                                                  | `running`                                                                      |
| `starting`    | spawn fails                                                                                  | `exited` (`terminal.spawn_failed`)                                             |
| `running`     | process exit / `killTerminal` (ends the whole session, §5.13)                                | `exited`                                                                       |
| `running`     | host link lost (`host.disconnected`), terminal has `tmux_session`                            | `lost` (input refused with `terminal.lost`)                                    |
| `running`     | host link lost, no tmux                                                                      | `exited` (`exit_code = null`, scrollback saved)                                |
| `lost`        | `host.connected`                                                                             | `reattaching`                                                                  |
| `reattaching` | `tmux attach -t =koda-<id>` succeeds / session gone                                          | `running` (snapshot re-sent) / `exited`                                        |
| `lost`        | `closeTerminal`                                                                              | removed; `tmux kill-session` sent on next connect                              |
| `exited`      | Restart                                                                                      | `starting` (same id, cwd, title; tmux: same session name after `kill-session`) |
| `running`     | Core or PTY-host shutdown (local)                                                            | `exited` (`exit_code = null`, scrollback saved)                                |
| any           | `closeTerminal` (a `device:` caller needs an approval unless the terminal is `exited`, §3.5) | removed; for tmux terminals `tmux kill-session -t =koda-<id>`                  |

Renderer detach/attach does not change state.

### 4.4 Forge sync per resource

| State          | Event                                    | Next                                         |
| -------------- | ---------------------------------------- | -------------------------------------------- |
| `idle`         | `next_poll_at` reached or `refreshForge` | `fetching`                                   |
| `fetching`     | 200 / 304                                | `idle` (interval per §5.12)                  |
| `fetching`     | 401                                      | `unauthorized` (account → `expired` via L16) |
| `fetching`     | 403/429 rate limit or `retry-after`      | `rate-limited` until reset / retry-after     |
| `fetching`     | network error / 5xx                      | `backoff` (30 s doubling to 15 min)          |
| `unauthorized` | account reconnected                      | `idle`                                       |

Each polled repo registers the L22 `sync_jobs` row `forge:<rep_id>` when its first `forge_sync`
row is created. It removes the row, with `sync_job.changed`, in the transaction that removes the
project or points it at a remote without a forge, and a poll that ends later writes none back (R4667).
It also removes the row of a project whose account was removed or waits for a new sign-in: when the
account changes, at the start, with "Sync now" and at the end of a poll (R4731). No poll starts for
such a project, so the row would stay as it was. The next poll after the sign-in writes it again. An
account that is out of reach, or whose token has to be refreshed, keeps its row.
At its start the forge module sets a row that a stopped Core left `running` to `idle` or `failing`, by
`last_error`, and drops a row without a project (R4668). While it polls, it sets `running` on `fetching`, `idle` with
`last_success_at` on 200/304, `failing` with `last_error` (and `network_error`) on `backoff`,
`unauthorized` or `rate-limited`, `next_due_at` = the earliest `next_poll_at`, and emits
`sync_job.changed` on each change.

Keep the response status, remaining quota sample, cached fallback and retry delay
specific to the resource being refreshed. A check with no request has no HTTP status.
When two resources of the same repository overlap, the job stays `running` until
both finish. A failure or stale fallback on either resource makes that job `failing`,
regardless of completion order. A successful sibling retains its normal interval.
A successful refresh after that batch clears the job failure. If the initial job
write fails, leave no pending refresh in memory. The next request starts a new
job transition. Use L22 §2.1 for the `network_error` column (R3312).

### 4.5 Explain failure / Fix checks

Explanation: `running` → `done` (summary stored) | `failed` (error key). A new request for the same
job while `running` returns the same id; after `done` it re-runs only if the job ran again.
Fix checks: creates or reuses a session and a run (L06 states apply).

## 5. Rules and limits

### 5.1 Git execution through the `Workspace` port

- Every git call is `workspace.exec('git', args, { cwd, env, stdin?, timeoutMs, signal })` (L08
  §5.7) — argv only, no shell, on the project's host. Requires git ≥ 2.39 (checked at `addProject`,
  `git.version_too_old`).
- **Projects on a host (M10).** The same services run for a project on an SSH host. Every call
  names the host of its workspace, and nothing falls back from a host to this computer or back. The
  desktop keeps the rows. The host supplies its own search path and home and gets the Git-specific
  environment, never the one of the desktop.
  - A trust given on this computer says nothing about a host: the key of a host's project in
    `trusted_folders` is `ssh://<hst_id><path>` (R4859).
  - Only a sandboxed Git gets a room of the host's sandbox (L24b §5.7). The Git calls that Koda
    makes for a person run hardened but unconfined, as here (R4857).
  - The private index of a checkpoint is a folder `idx-<ulid>` in the namespace of Koda on the host.
    The credential of an account comes over the bridge of §5.6 for one call, 120 s at most (R4861).
    The address of the forge is resolved here and pinned there. A signing key stays on the desktop.
  - A vanished folder, a host without a link and a `HEAD` that moved are three answers:
    `code.worktree_not_found` with the worktree `missing`, the error of the link with the rows as
    they were, and a repository that is read again. When the reply of a commit or push is
    lost with the link, Koda waits 30 s for the link and looks at the repository: a commit is
    recognised by its parent and message, a push by the remote ref. It is never sent again
    without an answer (R4860).
  - On a Windows host the paths are its own, in the one spelling that the disk gives them, and always
    with a drive. A share (`\\server\share`) is refused: the file transfer does not reach it, and
    Git would offer the login of the user to that server (R5078). In the key of the trust the drive
    comes after a slash: `ssh://<hst_id>/C:\…` (R5077).
- **Hardened invocation.** Every git call this module makes — background status/diff/log/numstat
  polls, fetches, pulls, stash operations, commits, pushes and worktree commands, in trusted and
  untrusted repos — uses L08 §5.12's hardened invocation unchanged: its git program-key list drives
  the fixed `-c` set, the per-repository enumeration (filter, diff and merge drivers, credential and
  transport keys) and the environment (`GIT_ASKPASS`, `SSH_ASKPASS`, `GIT_PROXY_COMMAND` empty); this
  document does not restate them. The URL Koda validates before a fetch or push is the effective
  one after rewrites. Validate the fetch target with `ls-remote --get-url` and **all** push
  targets with `remote get-url --push --all`. Check each against account scope. Keep the file transport disabled even for
  clone, fetch, pull and worktree creation. Disable recursion with the flag on
  clone, fetch, pull and push and with `-c submodule.recurse=false` on worktree add. Network calls add
  the credential helper of §5.6 after L08's `credential.helper=`. The only call that runs repository
  hooks is the explicit `execute`-class commit of §5.6, under L08 §5.12's hook rule.
- **Argument and URL injection** (edge#12). Every user-, agent-, forge- or file-supplied ref,
  branch, path, remote name and URL goes after `--end-of-options` (refs, remotes, URLs) or `--`
  (paths) in argv. Independently, any such value that starts with `-`, contains a control
  character, or breaks the `git check-ref-format --allow-onelevel` rules (refs and branch names;
  checked in the Core, the rule set tested against git) is rejected
  with `git.invalid_ref` before git runs. Clone and fetch URLs are accepted only in the forms
  `https://host/…`, `ssh://[user@]host[:port]/…` and scp form `user@host:path` (no `::`, no
  leading `-` in host or path); `ext::`, `file://`, `fd::`, other transports and local paths →
  `git.url_refused`. The same validation applies to remote URLs read from `.git/config` before
  Koda fetches or pushes, and to `code.cloneOnHost` (L24b calls this module).
- Base env: the L03 §5.5 git consumer env plus `LC_ALL=C`, `GIT_PAGER=cat`, `GIT_EDITOR=:`,
  `GIT_TERMINAL_PROMPT=0`, and `GIT_OPTIONAL_LOCKS=0` for read-only status/diff polling.
- **SSH remotes** (edge#15): fetch, push and clone to an `ssh://` or scp-form remote always get
  `GIT_SSH_COMMAND="ssh -o BatchMode=yes"`, so a key needing a passphrase fails at once instead of
  hanging; a refused key maps to `git.ssh_auth_failed` with guidance. The transfer itself has the
  same time limit as HTTPS. A shorter limit would stop every large clone or push (R4086). The agent socket they get depends on
  where git runs (edge3#16):
  - **local:** the Core's own `SSH_AUTH_SOCK` when present; guidance "load the key into your SSH
    agent";
  - **agentless SSH host:** only when the host's `agent_forwarding` is on — the forwarded socket of
    that exec channel, given to Koda's own `fetch`, `push` and `clone` calls and nothing else (L24b
    §5.2); with it off git runs with no agent and fails fast with `git.ssh_auth_failed` and the
    guidance "turn on agent forwarding for this host or use an HTTPS remote". The error carries
    `context: 'onHost'`, which chooses that text;
  - **remote-core host:** no agent (the desktop's socket is never forwarded to a host Core), so SSH
    remotes fail fast with the same code and the "use an HTTPS remote" guidance.

  The agent shell tool, terminals and MCP servers never get a socket (L03).

- Timeouts: status/diff/log 15 s; fetch/push/clone 120 s (clone 30 min); worktree add 60 s.
  Git output is limited to 32 MiB per call. Exceeding this limit stops the process
  and fails with `rpc.payload_too_large`. The display limit in §5.5 applies only to a
  successful read (R3590).
- One write lock per worktree inside the Core serialises index-changing commands. A lock file that
  another program holds or left behind is reported as `git.index_locked`. The message says how to
  remove a leftover lock. Koda never removes it, because it cannot see whether a Git process
  outside Koda still uses it (R4088).
- Git writes its reason to stderr. The Core keeps the last 16 KiB in memory only to choose the error
  code, and never logs or forwards it. The child runs with `LC_ALL=C`. An SSH failure is
  `git.network` when the host did not answer or time ran out, and `git.ssh_auth_failed` otherwise.
  The Core looks up the address of an HTTPS host itself, and a lookup without an answer is
  `git.network` too (R4834).
  A refused HTTPS login is `git.auth_failed`. A missing remote ref is `git.ref_not_found`. A failure
  with no known reason is `git.command_failed` (R4087).

Command map:

| Operation                | argv (after `git`)                                                                                                                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| object format            | `rev-parse --show-object-format`                                                                                                                                                                                        |
| status                   | `status --porcelain=v2 -z --branch --untracked-files=all --find-renames`                                                                                                                                                |
| diff (unstaged / staged) | `diff [--cached] --no-color --no-ext-diff --no-textconv --find-renames -U<n> -z -- <path>`                                                                                                                              |
| numstat for `+/−`        | `diff --numstat -z <merge-base>` + untracked line counts (files ≤ 1 MiB)                                                                                                                                                |
| log                      | `log -n <k> --format=%H%x00%s%x00%an%x00%aI%x1e --end-of-options <rev> --`                                                                                                                                              |
| stage / unstage          | `add -A --pathspec-from-file=- --pathspec-file-nul` / `reset --quiet --pathspec-from-file=- --pathspec-file-nul`                                                                                                        |
| discard tracked          | `restore --worktree --source=HEAD --pathspec-from-file=- --pathspec-file-nul`                                                                                                                                           |
| commit                   | `[signing flags] commit -F - [--amend]` with `GIT_AUTHOR_*`/`GIT_COMMITTER_*` env from the profile                                                                                                                      |
| push                     | `push -u [--force-with-lease=<branch>:<sha>] --end-of-options <remote> HEAD:refs/heads/<branch>`                                                                                                                        |
| fetch / clone            | `-c protocol.file.allow=never fetch --no-recurse-submodules --end-of-options <remote> [<ref>]` / `-c protocol.file.allow=never clone --no-recurse-submodules --end-of-options <url> <dir>`                              |
| stash list / pop         | `stash list -z --format=%gd%x00%s%x00%aI` / `stash pop --index stash@{<n>}` (n validated as an integer)                                                                                                                 |
| worktree add             | `-c protocol.file.allow=never -c submodule.recurse=false worktree add [-b <branch>] --end-of-options <path> <start>`                                                                                                    |
| worktree remove / prune  | `worktree remove [--force] --end-of-options <path>` / `worktree prune`                                                                                                                                                  |
| PR head                  | GitHub `fetch --end-of-options <remote> refs/pull/<n>/head`; GitLab `… refs/merge-requests/<n>/head`; Bitbucket `fetch --end-of-options <source clone URL> refs/heads/<source branch>` (rule below the table, edge4#20) |
| push outcome check       | `ls-remote --end-of-options <remote> refs/heads/<branch>`                                                                                                                                                               |

**Bitbucket PR head (edge4#20).** Bitbucket Cloud exposes no pull-request ref, so the head is fetched
from the source repository, which may be a fork. `<source clone URL>` is the HTTPS `clone` link of
the API's `source.repository` (re-read through the account's token, never taken from a webhook
body); it is accepted only when its host equals the account's forge host and it passes this
section's URL rules, else `git.url_refused`. `<source branch>` (`source.branch.name`) and
`<branch>` pass the ref rules. The fetch uses the credential helper of §5.6 with the account of
the destination repository (the forge-host rule keeps the token on that host). After the fetch,
`rev-parse --verify --end-of-options FETCH_HEAD^{commit}` must equal the API's
`source.commit.hash` (compared as a prefix when the API returns the short form, at least 12 hex
characters, else the full ID). Verify before creating the branch and return
`forge.pr_head_mismatch` on mismatch (R2444), because the source branch moved or the source is not what the API
described. A fork the account cannot read fails with `forge.not_found` and the PR stays
reviewable from its diff only.

### 5.2 Object IDs (SHA-1 and SHA-256)

- `object_format` is read at `addProject`. All SHA columns are `TEXT` validated by
  `^[0-9a-f]{40}$|^[0-9a-f]{64}$` matching the repo's format; parsers never assume 40 characters.
- Display uses the first 7 characters; ambiguity checks use `rev-parse --short` on the host.
- Compare the local format with the forge's actual object format. GitLab can return
  `repository_object_format = sha256`. A confirmed mismatch reports
  `forge.object_format_mismatch` for the affected operations. Missing format information
  stays unknown until verified. Preserve local operations.
- Test fixtures create repos with `git init --object-format=sha256` and `sha1` and run every git
  test on both.

### 5.3 Projects

- `addProject` accepts any folder (realpath; must not be inside the L09 §5.9 path denylist, `code.path_denied`),
  with or without a Git repository (§5.3.1), or a clone URL (validated per §5.1; `git clone` into `<into>`, default setting `git.projectsFolder`,
  L26).
- Projects (kind `repo`) and pull requests in `forge_objects` (kind `pull`) are indexed by L25's
  `search` consumer, which reads each entity through the `SearchSource.document` port (§3.2, L25
  §2.1) when the
  `repo.*` and `pr.*` events of §3.6 arrive; rows go when the repo is removed.
- Forge detection: parse the `remote_name` URL (https or scp/ssh form); host `github.com` or a host
  matching a connected GHES account → `github`; `gitlab.com` or a GitLab account `base_url` host →
  `gitlab`; `bitbucket.org` → `bitbucket`; anything else → `local`, where git works and forge
  features are off until the user names the forge in project settings (a self-hosted Gitea or
  Bitbucket Data Center can then be reached through L15 as an MCP server, and git works as for any
  remote).
- `Repo.hostId` = `repos.host_id` or the id of "this machine" (a fixed `hst_local` row, L24b).
- Existing worktrees made outside Koda (`git worktree list --porcelain`) are imported as rows at
  add and on each open; Koda never removes a worktree it did not list.

#### 5.3.1 A folder without Git (R5880–R5889)

A project is a folder that the person trusts. A Git repository in it is a fact about the folder
([ADR 0212](../../adr/0212-projects-without-git.md)). `Repo.git` is the only place that says it: `false`
is sent, and a repository sends nothing. Nobody finds it out from the error of a Git command.

| The folder                                                                | What `addProject` does                                                                                 |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| has a `.git` folder that Git reads                                        | a repository, as before, also in the home folder, where its trust is then refused                      |
| has no `.git`                                                             | a project without Git. Koda starts no repository and asks nothing                                      |
| is inside a repository                                                    | a project without Git, of that folder alone. `folder.inside` names the repository                      |
| contains repositories                                                     | a project without Git. `folder.contains` names up to 20 of them                                        |
| has a `.git` that Koda does not work with (a submodule's file, a link)    | `git.not_a_repository`, as before. Git follows it to settings and hooks that the review would not show |
| without `.git`: is the home folder or above it, a root or a system folder | `folder.forbidden`, as for the trust of a folder (L03 §5.13): nobody could trust it later              |
| without `.git`: is in a `.git`, or holds or is in the data of Koda        | `folder.forbidden`                                                                                     |

- It has one primary worktree, so files, search, terminals, sessions, instructions, tasks, channels
  and trust work as in a repository, also on a host.
- Every query or command that asks Git or a forge answers `git.not_a_repository` before it starts a
  process. The screens do not ask: they look at `Repo.git`.
- **Trust.** The review says that agents will read and change the files and follow the
  instructions in the folder, and what Koda cannot undo here (L06 §5.13). `git_config_hash` records that
  there was no repository. Each review and each session looks again: with a `.git` that is no repository for
  Koda, the review ends with `git.not_a_repository` and the session with `code.git_config_changed`. In a folder that
  is inside a repository, Git commands of an agent follow that repository's settings and hooks. The review
  names the repository and says that it does not show them. `.koda/worktree.json` and `.worktreeinclude` are for worktrees, so nothing of them
  is read or run.
- **Becoming a repository.** `code.listRepos` and `code.getRepo` look at the folder, and while the page
  of the project is used the Core watches it for a `.git`. The project keeps its id, its
  conversations and its trust if the repository holds only what `git init` writes: `core.*` and
  `extensions.*` keys that run nothing, and `.sample` hooks. With anything else the next use is refused
  with `code.git_config_changed` until the person confirms.
- **Losing its `.git`** makes it a folder again. Linked worktrees become `missing`, and the forge job ends.
  A folder that cannot be read now (a disk or a host that is away) changes nothing.
- `code.startGit` runs `git init` with no template. It is offered only for a folder that is not inside
  a repository and contains none, because there it would hide files from another repository.
  Nothing is added or committed.

### 5.4 Worktrees

The composed Core uses one project authority for conversations, checkpoints, Git tools,
MCP discovery and terminal launch. Project roots and checkout paths are revalidated on
use. The connected forge resolves from the repository's own profile and canonical
endpoint. Visibility and active port status are driven by desktop focus and live
terminal ownership. The Core stops project monitors, terminal sessions and remote
polling before closing the account manager and storage (R3238).

- Location: `<git.worktreePath>/<repo name>/<worktree name>` (default `~/Koda/worktrees`, on a host `<home of the host>/koda/worktrees`, R4858) on
  the project's host. The names of folders that are there already are taken in the letters that the
  disk has for them; any other difference is a link, and `code.path_denied` (R5356). Branch name: `<git.branchPrefix><slug>` (default prefix `koda/`); from an
  issue: `<prefix><number>-<slug of title, ≤ 40 chars>`; from a PR: the PR's head branch name when
  the PR's head repository is the base repository and no local branch of that name exists; else
  `<prefix>pr-<number>`. A PR is from a fork when its head repository differs from the base
  repository (GitHub `isCrossRepository`, GitLab `source_project_id ≠ target_project_id`, Bitbucket
  `source.repository ≠ destination.repository`); such a worktree records `origin_kind = 'pull'`,
  `origin_pull_head = 'fork'` and always uses `<prefix>pr-<number>`.
- **Fork worktrees are not pushed.** `code.push` and the agent's `git_push` without an explicit
  target from a worktree with `origin_pull_head = 'fork'` are refused with `git.pr_from_fork` and
  the guidance that the contributor's branch is not writable from here; the diff, review comments,
  notes and "Send to agent" keep working. Pushing such a branch elsewhere is the explicit
  `git_push { remote, branch }` under L09 (L08 §5.10). So a fork's commits never land on a
  same-named branch of the base repository.
- Start ref: `from.ref` resolved after `git fetch <remote> <ref>`; issue → the default branch; pull
  → the PR head; checkpoint → the checkpoint commit (L06 fork-from-checkpoint), on a new branch.
- `taskId` (when given, or set later by L17) is stored on the worktree for task development.
- Shared files: `.worktreeinclude` (gitignore syntax, matched with `ignore` 7.0.17) and `.koda/worktree.json`
  `{ "include": string[], "link": string[], "setup": string[], "archive": string[] }`, both read
  from the primary worktree. `include` entries are copied (≤ 2 000 files, ≤ 200 MiB total, else
  the copy stops with a warning); `link` entries become symlinks (junctions on Windows). Paths
  escaping the repo root are ignored.
- Scripts: `setup` and `archive` are command lines run in order in a visible terminal
  (`kind='setup'|'archive'`) with the user's login shell — they are the repository's own scripts,
  so they run only when the repo is trusted **and** the sha256 of the list equals the approved hash
  (`code.approveScripts`); a changed list asks again. Setup timeout 30 min, archive 5 min.
- Limits: 50 worktrees per repo, 200 in total (`worktree.limit`).
- Removing a worktree also deletes its run cache directory `<run temp root>/cache/<wtr id>/` (L09
  §5.10) on the worktree's host.
- On a host, a `session`-kind fork of a mirror message (L24b §5.24) calls
  `createWorktree({ repoId, from: { checkpoint: <run's checkpoint ref> } })` on that host's
  `Workspace`; the checkpoint ref lives in the host repository (L06 checkpoints are created where
  the run ran), so no data moves through the desktop. The host
  answers with the ref once the files of its last run are put aside.
  Match the repository's target to the workspace before checking either path. A grant for a local
  path cannot authorize the same path on a host. Each host has a distinct trust digest (R3272).
  Confirm the session, checkpoint and repository after the workspace creates the checkout.
  Publish only an independent worktree on the original repository and host (R3273).
- Recreate a missing non-primary checkout with `from: { missing: worktreeId }`.
  Reuse its ID, name, local branch and links. Never create a branch, force
  an occupied target or replace the task or agent. Require the current
  configured destination to match the registered path. A missing branch
  or moved parent needs manual reconciliation. The optional `displayPath`
  exposes only the final directory name with an ellipsis (R2377).
- Cleanup: `removeWorktree` refuses a dirty tree without `force`, refuses the primary, and refuses
  while a run is active in it. `deleteBranch` defaults to true when the branch's PR is merged, else
  false. Setting `git.autoCleanupWorktrees` (L26): `off`, or `1d`, `7d`, `30d` after merge,
  applied only to clean, idle worktrees; it emits `worktree.cleanup_scheduled` (inbox item) and
  deletes 24 h later unless kept. `worktree prune` runs at project open.
  `code.updateProject` accepts an optional `cleanup: { worktreeId, keep }`
  for a non-primary checkout of that repository. A checkout marked
  `keepAfterMerge` stays out of automatic cleanup without changing
  workspace settings. Its owner can still remove it explicitly.
  Only a merged pull cached for the active forge identity, with the same
  source branch and exact checkout head, can trigger cleanup or default
  branch deletion. Never infer it for a fork. Bind each notice to a
  `targetDigest` of that scoped pull, head and last update. Verify again
  after the archive script. Resuming cleanup, a new merge or a change of
  account requires a new 24-hour notice (R2362).
  Only the latest notice for that worktree can authorize removal. A change
  in the effective forge selection invalidates it immediately. Returning
  to the prior account starts a fresh notice period even if the interim
  account had no merge. Recheck membership, trust and the current merge
  while the checkout is still in the archive phase (R3983).
  Parent creation checks the pending checkout, workspace path and signed
  repository at each directory. Only a verified checkout receives file
  access during copying. A session or hook still requires a ready tree.
  Creation may report `offline` and `copy_limit` warnings alongside the
  resulting worktree so the client can explain what was skipped (R2358).

### 5.5 Source-control state and diffs

- `SourceControlState`: `branch`, `baseBranch`, `ahead`/`behind` (vs upstream when set; without
  upstream, `ahead = rev-list --count <remote>/<base>..HEAD` and `behind = 0`), `changes` from
  porcelain v2 (`conflicted` for unmerged entries; a file both staged and modified appears twice,
  once per section), `recentCommits` = last 3, `notes` = `review_notes` of the worktree.
- `Worktree.added/removed` = numstat of merge-base(base, HEAD) → working tree, plus untracked
  files' line counts; recomputed with the status refresh.
- Parse unified diffs into `DiffFile` hunks with old and new line numbers. Use the
  extension map shared with the UI highlighter for `language`. Binary files have
  `binary: true` and no hunks. For text, return complete lines up to 1 MiB of patch
  text or 5 000 additions and deletions combined. Set `truncated: true` when the next
  nonempty line does not fit. Count headers, context and line endings toward the
  byte limit.
- For a tracked patch, decode UTF-8 as Git produces bytes, including across read
  boundaries. Redact the whole decoded patch before parsing its lines on demand.
  A multiline pattern can outgrow the live redactor's hold-back window (L03 §5.6).
  Reject a cancelled read, failed process, invalid UTF-8 or invalid result without
  sending partial hunks. Check both paths of a rename before reading the patch.
  Recheck working-file metadata before replying (R3590, R3591,
  [ADR 0174](../../adr/0174-project-diff-parsing.md)).
- Refresh: a watcher on the worktree (native recursive watch locally and on remote Cores; 5 s
  polling of `status` for agentless hosts) debounced 300 ms, active only while the worktree is shown
  or has a running session. During a slow refresh, coalesce elapsed debounce windows into one
  trailing read. Stop it when the watch expires or is replaced (R3252). A source-control query renews a 60-second
  watch. The focused, visible client refreshes every 30 seconds and when
  opening the worktree. An active run extends the watch at expiry. A
  hidden client stops renewing it (R2445). The status bar of a visible window also keeps it (L22 §5.2).
  `.git` internals other than `HEAD`, `index` and refs are ignored. The Git directory of the worktree
  has a watch of its own (R4429). The watcher does not descend into directories git ignores (read once with
  `git status --ignored=matching --porcelain=v2 -z` at attach, refreshed when `.gitignore` changes)
  nor into `node_modules`, `dist`, `build`, `target`, `.venv`, `venv`. If the platform refuses a
  watch (`ENOSPC` from the inotify limit, `EMFILE`), that worktree falls back to 5 s status polling
  and the source-control view shows a one-time hint. Each refresh emits a `worktree:<id>` change;
  a HEAD change also emits `worktree.head_changed`.
  The [desktop test](../../../e2e/electron/code-panel.electron.ts) keeps a
  SHA-256 checkout open, edits a tracked file twice and restores it. The
  selected split diff must show the second text even if the path, byte count
  and line counts are identical, then disappear once the tree is clean (R3318).
- Discard: tracked files via `restore`; untracked files go through `Workspace.moveToTrash` (L08
  §5.7: data-dir trash locally, `~/.koda-trash/` on a host, kept 7 days).
- **Open file.** `code.openInEditor` applies L14 §5.10's executable test (mode bit, extension list,
  app bundle) to the realpath inside the worktree: an executable file (`fix.command`, `setup.app`,
  `x.desktop`, `run.bat`, `a.lnk`, `tool.exe`, a script with the execute bit) is revealed with
  `os.showItemInFolder` and never opened, and the result says `revealed: true`. A worktree on a host
  has no local path: the call returns `code.path_denied` with `params.reason = 'host'`, and the UI
  hides "Open file" there.

### 5.6 Commit, push and the Git profile

- Profile resolution: the repo's `git_profile_id` if it exists, else the default profile
  (`resolveRepoProfile`). No profile → commits use the repo's own git config identity, and
  `git.identity_missing` if that is empty.
- Compatibility: `isCompatible(provider, forge)` (`local` profiles fit every repo; `local` repos
  accept every profile). An incompatible pick is refused by `updateProject`
  (`git.profile_incompatible`). An incompatible default counts as no profile (R4052).
- Identity: `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL`/`GIT_COMMITTER_NAME`/`GIT_COMMITTER_EMAIL` from
  the profile on every commit (the L03 git consumer list), never written to the repo config.
- Signing: SSH → `-c gpg.format=ssh -c user.signingkey=<key> -c commit.gpgsign=true` (uses the
  user's `ssh-keygen`/agent); GPG → `-c gpg.format=openpgp -c user.signingkey=<id> -c
commit.gpgsign=true` (user's gpg-agent and pinentry). The signing programs are always the pinned
  ones of L08 §5.12 (`gpg.program`, `gpg.ssh.program`, `gpg.x509.program` from the user's global
  configuration or git's default, never the repository's; `gpg.ssh.defaultKeyCommand` cleared). A
  profile with `signing_kind = none` passes `-c commit.gpgSign=false -c tag.gpgSign=false`, so a
  repository cannot turn signing on to run a program. Failure → `git.signing_failed`. Discard diagnostic bytes to avoid exposing signing details. Koda never holds private keys.
- Agent Git operations use the existing run reservation and the same per-checkout index
  queue as the panel. Resolve the checkout from the active session and recheck its grant,
  actual refs and selected contents after any approval. Never take another worktree
  writer for an agent mutation. A failed selected commit can leave those files staged,
  just as an explicit stage followed by a failed commit can. Publish events after the
  actual Git result and invalidate the checkout (R2832–R2833).
  A prepared push also identifies its repository, worktree, destination
  branch and full HEAD for a native connector. Compare those fields to
  the approved request. The display text carries no authority (R3330).
- Co-author: with setting `git.coAuthor` on, commits made inside an agent run append
  `Co-authored-by: <Agent name> (Koda) <<agent slug>@agents.koda.invalid>`.
- Messages are typed by people or written by agents in their runs; Koda does not generate commit
  messages in the panel.
- Hooks run (trusted repos only) and only in the commit itself, which is an `execute`-class
  operation (L09): the panel's Commit button is the user's explicit action; an agent's commit with
  hooks needs an `execute` decision. Before committing, pushing, fetching or pulling in a trusted
  repository, the repository-local configuration and hooks hash is compared with `git_config_hash`
  (§4.1). `--no-verify` is never used by the panel; an agent tool may pass it
  only with an approval (L09).
- The native tool confirms a hook skip with a one-use decision even when no active hook
  is found. A reviewed active hook or merge driver requires `execute` and a sandbox.
  A force push also needs a one-use decision (R2836).
- **Push and fetch credentials** (edge#14). HTTPS remotes use the profile's account (or, without a
  profile account, the repo forge's default account). Git runs with `-c credential.helper=` (clears
  every configured helper) followed by `-c credential.helper=<koda-git-credential> <call dir>`
  (both paths shell-quoted, since git hands helper strings to a shell),
  `-c credential.useHttpPath=true` and `GIT_TERMINAL_PROMPT=0`. Git calls the helper with
  `get`/`store`/`erase` and the request fields `protocol`, `host`, `path`. The helper answers `get`
  only after the Core checks `protocol = https` and `host` (git's `host` field, which carries
  `host:port` when a port is given; compared including the port, an absent port meaning 443) equals
  the account's forge host
  (`getForgeCredential`, L16 §3.5); any other host gets no answer and the call fails with
  `git.credential_host_mismatch`, so a remote, redirect or submodule on another host never receives
  the token. When the repository-local configuration sets a transport key of L08 §5.12 (`http.*`,
  `remote.*.proxy`, `url.*`, `credential.*`, `core.gitProxy`), the helper answers nothing in an
  untrusted repository, and in a trusted one only while `git_config_hash` matches (§4.1).
  Koda refuses a transfer with `git.url_refused` for an `http.*` key that it neither sets itself nor
  knows. It knows the pace of a transfer (`postBuffer`, `lowSpeedLimit`, `lowSpeedTime`, `version`,
  `maxRequests`, `minSessions`, `keepAlive*`) from any file, and whom TLS trusts (`sslBackend`,
  `sslCAInfo`, `sslCAPath`, `sslVersion`, `sslCipherList`, `schannel*`) only from the person's own
  file, for all addresses or for one (R5112). How to sign in to a proxy (`proxyAuthMethod`, `proxySSL*`)
  counts from that file too, and does nothing, because Koda gives Git no proxy (R5713).
  `store`/`erase` are ignored. The token never appears in argv, repo config or the child env
  (except on an L24b §5.30 tier-2 Windows host, below, where it is in that git child's environment,
  stated on the host card); each call dir allows any number of `get` requests (git asks for username and password in one
  exchange, and may ask again after a redirect) for the 120 s life of that git process, then is
  deleted.
- A hook runs only for the exact trusted local checkout with a verified
  Git directory. Allow writes in that checkout and required common Git
  metadata, keeping the Git configuration and hooks protected. A shared
  proxy port carries no proxy authorization for this process (R2368).
- Bind a transfer to the selected native account, external user, forge
  origin and credential reference (R2365). Compare the request's exact
  decoded repository path, HTTPS protocol and effective port. Validate
  both before and after reading the credential. A sign-out closes the
  channel. A disconnected account, a changed identity or an expired grant
  cannot answer a new request. Reject repeated security fields and trailing
  data after the frame. An MCP resource token cannot serve a Git remote.
- **Helper interpreter.** The packaged build turns the `RunAsNode` fuse off (L29), so the helper
  cannot be Electron running as Node and Koda ships no Node binary. `koda-git-credential` is a
  shim with no logic: a POSIX `sh` script on macOS and Linux and a small signed native `.exe` on
  Windows, shipped unpacked from ASAR (L29) and exercised by `--smoke`. Locally the call dir is a
  0700 temp dir holding two named pipes (Windows: one named pipe whose name is in the call dir
  file); the shim writes git's request to one and copies the Core's answer from the other. All
  checks and the vault read happen in the Core (its utility process). On agentless SSH hosts the
  call dir is `~/.koda/n/<namespace>/run/<id>.cred.d/` (0700) holding the shim, its two pipes and,
  while one shim asks, the file of its turn (R5629), bridged by L24b's credential side channel of the `Workspace` port (R24, L24b §5.5); the same host
  rule and "any number of `get` requests for the life of the git process" apply, the token travels
  only inside the SSH channel, and the dir is removed when the call ends. On remote-core hosts the
  host Core runs this same helper locally with the credential it received in memory (L24b §5.10).
  On a Windows agentless host (`capabilities.windows.gitCredential = 'env'`, L24b §5.30 tier 2 and,
  until a program for it is uploaded, tier 1 too, R4774) the helper is an inline `credential.helper` string run by Git for
  Windows' own `sh`: it answers `get` only when `protocol = https` and `host` equals the account's
  forge host, with the token from a variable set only in that git child's environment (never in
  argv, never written to disk, the variable name per call), and nothing for `store`/`erase`; the
  Core still checks the forge host before setting the variable, and every other host gets no
  answer (`git.credential_host_mismatch`). The children that get the variable are the ones that talk
  to the forge: the transfer, its probe and `git lfs push`. A Git that runs a hook of the repository
  never gets it and fails with `guardrail.denied` (R4870). The variable is visible to processes running as the
  same Windows user for the life of that git call, which the host card states for tier 2.
  This section is the only definition of the helper; L24b only transports it.
- **Git LFS.** A repository whose `.gitattributes` uses `filter=lfs` is pushed with L08 §5.12's
  LFS rule: `git lfs push` under the same hardened invocation and credential helper before the
  push, `git.lfs_missing` with install guidance when `git lfs` is not installed. The user's global
  `filter.lfs.*` drivers are not overridden (only repository-local drivers are, L08 §5.12), so
  status, stage, discard and checkpoints see pointers as git does.
- SSH remotes use the user's own SSH setup through the agent socket (§5.1); Koda supplies no key.
  A `local` profile pushes with the user's ambient credentials and cannot use forge features.
- Agent transfers bind a reviewed remote name, its effective endpoint and the current
  checkout. A permission for the fetch URL cannot authorize a different push URL. Check
  the latter with a read of the exact remote ref before replaying a push. The read uses
  the same account and destination checks and never uploads LFS objects. Agent processes
  carry the run and step ids, including sandboxed hooks and drivers (R2830–R2831).

- Risk classes: the panel commands above are the user's own actions (a device reaches them only
  through the principal rules of §3). Agents act through L08's git and forge tools, whose classes
  are L08 §5.10's (pushing a feature branch is `write` + `network`; `publish` only for the default
  or a protected branch, matching `canPublish`; force adds `delete`); L09 decides them.
- Treat unknown protection as requiring `publish`. A force push uses the full object id
  from the reviewed remote-tracking ref. A changed lease requires a fresh decision.
  A separate push URL or named alternate remote never inherits the project's branch
  protection observation, even on the same host and port. Refuse multiple push URLs,
  including repeated entries, before acquiring a grant. A named alternate remote gets
  no implicit project account. Recheck its host with the run's egress policy just like
  the project remote (R2834, R2840).
- Idempotency: `commit` and `push` take `idempotencyKey`; a repeated key returns the first result.
  After a crash, an interrupted push is "outcome unknown" (L06) and is checked with
  `ls-remote` before anything is retried.
- **Checkpoint** (primitive for L06 rewind; L06 decides when, taking one at run start and one at
  run end, core#30): copies the real index to a temporary index file (`GIT_INDEX_FILE`), so
  unchanged tracked files are not re-hashed. The copy keeps the modification time of the real
  index, because Git compares whole seconds and reads a file again only when its entry is not older
  than the index (R4139). It adds untracked, non-ignored files of ≤ 10 MiB with
  `add -A` on that index (larger ones are skipped and listed in the result's `skipped`);
  `write-tree`, `commit-tree` on HEAD, and `update-ref refs/koda/checkpoints/<session>/<n>`. It
  never touches the branch, the user's index or the stash. Deadline 2 s (L27 budget: ≤ 2 s p95 on a
  100 000-file repo with a warm index); past it the git child is killed and
  `code.checkpoint_timeout` is returned. The ref suffix combines the clock, a ULID
  and the start or end label. A cancellation racing publication removes the new ref only
  if it still points at the commit just created. It never follows a symbolic ref during
  publication or cleanup (R3251). Pruning removes refs older than 30 days or
  beyond 200 starts and 200 ends per session, preserving live checkpoint
  references. Capture and restore serialize separately from the worktree
  writer reservation (R2440). The `checkpoints` rows that point at these refs belong to L06. Restore is
  `restoreCheckpoint` (§3.2 ports). The private start commit records
  fingerprints of ignored files, ignored directories and oversized omissions.
  Git's matching ignore mode distinguishes a whole directory from individual
  ignored entries. For a path newly present at run end, check that record
  and its directory prefixes before assuming the run created it. For all
  eligible paths, check current exclusions against the real index. The
  NUL-delimited `check-ignore` query takes its paths on stdin.
  Git rejects its global literal pathspec option for this query.
  Every pathspec used by a write remains literal (R3962).
  An untracked entry that is not one file of this checkout never fails a
  capture. A nested repository (`dir/`), a denied file and, on Windows, a
  name with `\` or `:` go to `skipped` with a null size and to the same
  fingerprints. Other systems accept both characters in a name (R4054).
  A file Git cannot read, for instance one that a container created as root,
  goes to `skipped` too, tracked or not. A file that disappears between the
  listing and the capture is left out. Neither fails the run (R4058).
  Restore compares each path by its kind: a link by its target, without
  following it, and a missing parent as an absent file. A path is **kept**,
  even with `force`, when the restore would remove something outside the
  range: a directory that holds other files where a file belongs, or a file
  or link where a parent directory belongs. A kept path is a conflict and is
  not among the paths returned. A submodule and what it holds are outside
  every restore (R4055).
  If the raw blob id differs, ask Git to apply its normal path-specific
  conversion to the same bytes before reporting a conflict (R3963).

### 5.7 Forges and accounts

R2390. Verify the reviewed remote before requesting the selected account's
native credentials. Bind the provider and configured origin to that target.
Use the account lifetime for outbound requests and screen the provider response
for reflected credential material before returning or caching it.

- Code uses a guarded adapter with the L16 account authorizer (ADR 0146). GitHub.com REST
  uses `api.github.com`, GraphQL uses `/graphql`. GHES uses the selected origin with
  `/api/v3` and `/api/graphql`. GitLab uses the selected instance's `/api/v4` and encoded
  project path. Bitbucket Cloud uses only `api.bitbucket.org/2.0`.
- Bitbucket → views: PR states `OPEN`/`MERGED`/`DECLINED`/`SUPERSEDED` → `open`/`merged`/`closed`;
  draft from the PR's `draft` flag (m6-verify); `reviewDecision` from participants' `approved` and
  `changes_requested` states; `mergeable` from the merge-check result (no checks → `checking`);
  checks = commit statuses; pipelines = Bitbucket Pipelines with steps as jobs and one stage per
  pipeline. The [native tracker](../../research/integrations/bitbucket-code.md) retired on
  August 20, 2026. Show that state and keep independently linked trackers available.
  Use `inline: { path, to | from }`. Offer supported merge strategies only. Fast-forward
  and rebase have different effects. No verified reversible per-PR auto-merge API is
  available (`forge.auto_merge_unavailable`). Use `getForgeCredential` for `bitbucket.org`,
  with `x-token-auth` for OAuth and `x-bitbucket-api-token-auth` for API tokens (m6-verify).
- Native tool clients keep their SDK adapters. Code handles validators, 202, 304 and log redirects directly.
- Counts for additions, deletions, changed files and commits are nullable. The
  [GitHub list](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests) lacks
  the detail counts. [GitLab](https://docs.gitlab.com/api/merge_requests/) reports a
  string change count that can be capped. [Bitbucket](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/)
  has separate diffstat and commit collections. Missing counts stay unknown.
- Account for a repo: the profile's account when it is on the repo's forge host, else the
  integration's default account on that host, else none (`forgeStatus.state = 'no-account'`, the
  tabs show "Connect GitHub/GitLab/Bitbucket" empty states).
  Match the complete HTTPS host including its port. Keep an expired
  selection visible and fail the operation. A removed profile account
  requires a new selection. Never infer an enterprise provider when
  multiple forge brands share a host (R2386).
  An inherited Git profile of another provider does not apply to the project,
  for forge reads or for Git commands. Resolve the integration default for the
  project host or report `no-account`. Commits use the repository's own Git
  identity, and the screens say so instead of naming the default profile.
  Usage counts leave the project out. An explicit incompatible choice still
  fails at `updateProject` (R3980, R4052).
- Auth paths (device flow, `gh`/`glab` reuse, PAT, enterprise) are owned by L16 §5.2.
- Mapping GitHub → views: PR `draft` → `state 'draft'`; `reviewDecision` from GraphQL
  (`REVIEW_REQUIRED` → `review-required`); `mergeable` from `mergeable_state` (`clean`,
  `dirty` → `conflicts`, `blocked`/`behind`/`unstable` → `blocked`, null → `checking`).
  GitLab → views: MR `draft`, approvals → `reviewDecision`, `detailed_merge_status` → `mergeable`.
- Authors: a PR is `author.kind = 'agent'` when `koda_pulls` records an `agent_id` for it, else
  `human`. Comments are `bot` when the forge marks the user as a bot.

Agent forge calls share the local coding session selection and signed project
review with Git (R3030). Inspect the checked-out branch and full object id
locally. A switch between branches at the same object changes the approval
binding. Validate model refs and paths before any Git command. Planning
makes no remote request and changes neither refs nor the index.

Offer agent operations only through a connected account with a matching
host, active membership, effective signed access and the required catalogue
scope. Recheck after authorization and after each exchange. A response that
arrives after revocation cannot populate the agent result. Bitbucket Cloud
has neither native tracker tools nor the GitLab or GitHub rerun operation
(R3031).

An agent first reads the object it intends to modify (R3032). Bind the
approving decision to the account's cached pull and head, issue revision
or pipeline attempt. Resolve a reply only when its thread identifies one
pull in that cache. Check the corresponding provider object again before
writing. Pull creation and workflow dispatch require the current checked-out
branch to match its remote head. An agent merge leaves the branch intact.
A review supplies its own body and selects no local drafts. On GitLab,
[an empty selection](https://docs.gitlab.com/api/draft_notes/) also
prevents publishing unrelated remote draft notes.

Use the same write receipts as the Code panel. A missing acknowledgement,
a partial multi-request write or an issue creation with
[discarded labels](https://docs.github.com/en/rest/issues/issues#create-an-issue)
leaves the effect uncertain. A retry follows the receipt rules of §5.8. An
issue creation is never repeated. Normalize the
order of workflow inputs and label sets before recording an agent request
so equivalent arguments still match a pending receipt (R3039). GitLab
[pipeline retry](https://docs.gitlab.com/api/pipelines/) includes cancelled
jobs. Select failed jobs individually when needed and reject a full rerun
that the provider cannot honor (R3033). Verify the job's parent pipeline
and commit before reading a GitLab trace or retrying a job. Only failed
jobs count toward a failed-only retry (R3037, R3040). The first retry can
advance the pipeline status and update time. Keep the original job selection
and verify the same pipeline, branch, commit and failed job before each
remaining retry. Stop on drift and report any partial write (R4021).

### 5.8 Pull requests

R2387. Bind forge requests to the reviewed project, the selected remote URL and
the matching account. Before creating a pull request, compare the current branch
and full local commit to an exact remote ref advertisement. Recheck the selected
remote, branch and local tip after I/O. Reject detached, missing, moved or
ambiguous tips with `git.not_pushed`.

- A pull summary or detail returns `null` for any of `added`, `removed`, `filesChanged` and
  `commits` that the forge has not reported and Koda cannot compute from complete data.
  Preserve a measured zero. The UI displays unknown counts as a dash (R2372).

Code stores account-bound projection keys and conditional GET representations in
`forge_objects`. A cursor names a position in one representation. If the account or page
changes, restart pagination. A pending write stores only its fingerprint and dispatch time.
An unconfirmed write is never automatically replayed.

**Write receipts (R4070).** Record a receipt before each write.

- Remove it when the provider refuses the write (any 4xx except 408), or when the transport proves
  that the request never left this machine (L03 §5.11). A closed connection proves nothing.
- Otherwise keep it. The first call returns its own error. When the user tries again, read the
  current state of the object before anything is sent.
- If the write took effect, finish the command and do not send it again.
- If it did not take effect, wait until 120 s have passed since the lost request, because a
  provider can still be working on it. Until then return `run.outcome_unknown`. A write that sets
  one absolute state (close, assign, resolve, approve, cancel, auto-merge) needs no wait.
- Compare times on the provider's clock, with the offset that the `Date` header of its responses
  gives. Without that header, an equal entry up to 10 minutes older leaves the outcome unknown.
- If several objects match, or the state cannot answer, return `run.outcome_unknown`.
- One hour after a lost comment, review, run or retry, an equal request is a new one.
- A lost merge covers every merge method of the same head commit.

Match a lost create, comment or run by account, content and time. For GitLab, use individual
discussions and separate approval. To request changes require the documented
[selective publication](https://docs.gitlab.com/api/draft_notes/#publish-all-pending-draft-notes)
support in 19.7 or later, send an empty draft ID list and verify the returned state.
A response that only marks a review as read cannot establish a change request.

- Create: from the worktree's branch after it is pushed (`git.not_pushed` otherwise); writes a
  `koda_pulls` row; `draft` default = setting `git.draftPrs`; title/body as typed; linked
  tasks/issues from
  `issue_links` and task development (L17) are appended as `Closes #n` only when the user keeps the
  prefilled line. "Opening as @handle" = the resolved account's handle.
- Review: approve is refused when the PR author is the same account (`forge.cannot_review_own`).
  Publish only the requested `submitReview.notes` and mark only confirmed effects sent.
  On GitLab require verified selective publication, or send individual selected notes.
  Keep approval as a distinct operation. Reconcile partial outcomes before any retry.
- Inline comments: GitHub needs `commit_id` = current head SHA, `path`, `line`, `side`
  (`LEFT`/`RIGHT`); GitLab needs a position with base/start/head SHAs. A line no longer in the diff
  → `forge.line_outdated`.
- Threads: reply via REST; resolve via GitHub GraphQL `resolveReviewThread` /
  `unresolveReviewThread` and GitLab discussion `resolved`. Follow GitHub review
  thread cursors before joining each thread to its root comment. Reject repeated
  cursors or an incomplete traversal at the page limit (R4026).
- **Comments to the agent**: `sendNotes` / `sendCommentsToAgent` send a user message to the coding
  session of the PR's worktree (the latest active one), creating a session with the PR's author
  agent (or the repo's `reviewer_agent_id`) when none exists. With no active session and no
  eligible agent, return `code.no_session` on local diffs and pull requests. Leave selected
  notes unsent. CI actions still use `code.no_agent` (R3288). The message carries each note as
  `{ path, line, side, body, codeContext (3 lines) }` and is marked as quoted forge content
  (untrusted when written by others).
  The web simulator applies the same rules to local and pull feedback (R3860–R3862).
  A local note belongs to its ready checkout. A pull needs a ready checkout bound to its
  repository and number. A matching branch name alone cannot identify it. Prefer the latest
  active session that has an active lead and is visible, writable and local. For a new session,
  try the pull's author agent before the project reviewer. Local notes use the reviewer.
  Skip inactive leads before ranking sessions and skip inactive authors and
  reviewers before dispatch. A later selection of an active reviewer can
  deliver a pending note (R4022).
  The [local feedback contract](../../../test/contract/m6-feedback.ts) exercises a
  refusal with no reviewer, then assigns a reviewer and resends one selected
  note. Observe run completion separately from the queue receipt. Verify the
  session belongs to the worktree, the quoted context contains three lines,
  the run reports taint and the unselected note stays pending (R3316).
  A pull can open its own checkout once a recipient is available.
  Validate the entire selection against the current head and diff before delivery. A reply
  without a line carries empty context. Deliver one quoted user message to the chosen lead.
  Treat the quoted data as untrusted, including mentions and slash commands. Mark only
  accepted notes as sent.
  Compare a saved note revision with the current pull before reading the diff.
  The files endpoint follows the pull number, so verify its head SHA, source
  branch, target branch and any reported base and start SHAs after reading the
  files. If the revision differs, stop with `forge.head_changed` before
  starting a run or posting an inline comment. A title change alone is fine.
  Check again after an agent review, before each selected comment and before
  following those comments with a review body or decision. Preserve receipts
  for comments already posted (R3315). Apply the same revision check to
  `pr_diff` before returning the files or updating the cached pull (R4024).
- Merge: methods allowed by the repo settings only (`forge.method_not_allowed`); `expectedHeadSha`
  must match (`forge.head_changed`); `deleteBranch` default true for PRs in `koda_pulls`.
  "Merge when ready": GitHub GraphQL `enablePullRequestAutoMerge` (requires the repo's auto-merge
  setting; otherwise the toggle is disabled with `forge.auto_merge_disabled`), GitLab
  `auto_merge` with the expected SHA on supported versions. No Koda-side auto-merge watcher.
  For Bitbucket Cloud disclose that the remote cannot atomically guard the approved head.
  Require `acceptNonAtomicHead: true` for this head and method, recheck immediately before
  submission and refuse drift. Follow a validated 202 task link and refresh the PR. Only a
  verified merge permits cleanup. Reconcile an uncertain result before retrying.

- Post-merge branch cleanup (R2383). Show the exact source branch and object id on
  the desktop. The confirmation must explain the race between the final read and
  deletion by name. Check the merged state, account and project, branch name,
  object id, default and target branches. Never remove a fork. Check protection
  through [GitHub branches](https://docs.github.com/en/rest/branches/branches)
  and [GitLab branches](https://docs.gitlab.com/api/branches/). Bitbucket
  enforces deletion restrictions server-side. Listing those
  [restrictions](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-branch-restrictions/)
  would require administrator scope. Re-read the exact reference immediately
  before deleting it. [GitHub](https://docs.github.com/en/rest/git/refs),
  GitLab and [Bitbucket](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-refs/)
  document deletion by name with HTTP 204. Never report a missing branch or
  pending response as a confirmed deletion. Repeat an uncertain deletion only by the
  receipt rules above, after the exact branch and object id were read again.

#### 5.8.1 Cached pull history (R2371)

The palette requests `code.listPulls({ repoId, state: 'all', cacheOnly: true, cursor? })`
to resolve recent items across states. This input returns at most 30 summaries
per page and performs no polling or network calls. Resolve the current account
before every page. An empty cache yields an empty page, and a cursor cannot
cross accounts. The normal state filters retain their regular refresh policy.

A summary refresh preserves the last detailed comments and checks for the same
account, pull, head and branches. Limit list previews to three comments while
keeping the detail available for replies. A new revision or a fresh detail
response replaces those collections, even when empty (R4025).
Append a newly confirmed GitHub review to the same pull's cached timeline.
Keep the latest 50 entries and distinguish review IDs from comment IDs (R4029).

### 5.9 Checks and pipelines

The Code API uses `check:<id>` and `status:<id>` for GitHub checks and statuses,
`run:<id>` for a workflow retry and bare numeric IDs for jobs. With `failedOnly`, a GitHub
workflow uses its `rerun-failed-jobs` operation. Read a job or check run first and skip it when
it no longer fails. Never send a bare job ID to a workflow endpoint. GitLab accepts job IDs only
and refuses the GitHub prefixes with `forge.action_unsupported` (R4049). A retried job or
check keeps its old ID and its old failure. A failed-only retry also skips one that a newer attempt
replaced (R4074). An Actions log linked
from a check requires the same repository, check URL, run and head. A running GitHub
job has no downloadable log. A [log redirect](https://docs.github.com/en/rest/actions/workflow-jobs#download-job-logs-for-a-workflow-run)
is downloaded without account headers or cookies. The log cursor counts source bytes.
Use `other` for triggers outside the four named categories. GitLab dispatch uses the
authenticated project pipeline endpoint with variables. Unsupported Bitbucket retries
cannot be converted to a fresh dispatch.

GitLab answers a retry of a skipped, manual or active job with the same 403 as a missing scope. Read
the latest jobs of the pipeline before the first write and retry only those that succeeded, failed
or were cancelled. Refuse the command with `forge.action_unsupported` when none is left. If a later
retry stops after some were accepted, report how many started (`context: partial`, `done`, `total`):
`run.outcome_unknown` when the answer was lost, else `forge.action_unsupported`. Refresh the
pipelines in both cases (R4073).

A lost retry took effect when the run is active or started later, or when the provider replaced
the job or check with a newer one. A lost dispatch took effect when exactly one manual run of the
same branch and account started since. Inputs are not reported, so two such runs stay unknown
(R4070).

- PR checks (GitHub): check runs + commit statuses for the head SHA, mapped to `Check.status`
  (`queued`, `in_progress` → `running`, conclusions `success`, `failure`/`timed_out`/
  `action_required` → `failure`, `cancelled`, `skipped`/`neutral` → `skipped`). GitLab: the head
  pipeline's jobs. For GitLab Fix and Explain, match each job's pipeline ID
  and commit against the selected pipeline or the pull's head pipeline
  before requesting its trace. If both a pull and a pipeline are selected,
  their commits must match. Use the selected pipeline's jobs and ID together.
  A mismatch stops delivery to the agent (R4023).
- A check ID says whether the forge holds a log (R4077). A GitHub Actions job and a GitLab job have a
  bare ID. `check:<id>` is a check of another app and `status:<id>` a commit status, on GitHub and on
  Bitbucket. Accept the job of a check run only from the app `github-actions` with a link to a job of
  this repository. The screen offers "Fix" only for a check with a log.
- Pipelines: GitHub Actions workflow runs (`trigger` from `event`: `push`, `pull_request` →
  `pull-request`, `schedule`, `workflow_dispatch` → `manual`). GitLab: pipelines with native
  stages. Bitbucket: one stage per pipeline, steps as jobs (Bitbucket's own `stage` blocks map to
  stages when present). Keep runs with other native events visible as `other`, including a
  workflow called by another workflow (R2373).
- **GitHub stage derivation (R65).** The Actions API has no stages, so Koda derives them as a
  best-effort enrichment over the API's job data:
  1. Read the workflow file at the run's `head_sha` (`GET /repos/{o}/{r}/contents/{run.path}?ref=`
     with ETag; ≤ 512 KiB; cached per `(path, sha)` in `forge_objects`) and parse it with a YAML
     parser in safe mode (no custom tags, aliases limited to 100, depth ≤ 64), then Zod-validate
     only `jobs.<id>.{ name, needs, strategy.matrix }`.
  2. Build the `needs` graph; a job's stage index = the length of the longest `needs` chain to it
     (topological layering); a cycle or an unknown `needs` id aborts derivation.
  3. Match API jobs to workflow job ids by name: the job's `name` (or id when unnamed), with matrix
     jobs matched by the `<name> (<values>)` prefix GitHub uses; reusable-workflow calls match the
     `<caller> / <callee>` prefix and take the caller's stage.
  4. Stages are named `Stage 1…n`, or by the single job id when a stage has one job.
     Any failure (file missing, too large, unparseable, unmatched jobs > 20 %, rate limit at
     background level) falls back to one stage "Jobs". The result carries
     `Pipeline.stagesInferred: true` and the UI shows "Stages inferred from the workflow file" with
     the file link; unmatched jobs go to a final stage "Other". Derivation never blocks showing the
     run: jobs render first, stages fill in when the file read returns.
- Only the forge can request a manual redirect response for a log or diff GET.
  Inspect a single Location on 301, 302, 303, 307 or 308. Never automatically
  follow it or forward the original headers. Validate the resource and pin the new
  destination separately before sending another request. Keep signed links in memory.
- Logs: GitHub job logs exist only after the job completes; a running GitHub job shows its step
  list and the message key `code.log_after_completion`. GitLab traces stream while running
  (`code.jobLog` polls with a byte offset every 3 s). Log text is ANSI-stripped to the colours the
  UI renders, capped at 64 KiB tail in views and 10 MiB per stream.
- Actions: re-run failed jobs (GitHub `rerun-failed-jobs`, GitLab `retry`), re-run one job, cancel,
  dispatch (`workflow_dispatch` / GitLab trigger with variables). Third-party check runs that the
  OAuth token cannot re-request → `forge.action_unsupported`.
- **Fix failing checks** ("Fix with <agent>"): agent = the agent of the worktree's latest session,
  else the PR's author agent, else `ci_agent_id`; sends a message to that session (creating it in
  the PR's worktree, or a new worktree from the PR) containing failing check names, URLs and log
  tails (≤ 16 KiB per check, ≤ 64 KiB total), marked untrusted. A check without a log is
  listed with `log: null`. Fail with `forge.log_unavailable` when no selected check has a log
  (R4077).
- `listPipelines` and `getPipeline` include the same opaque `attemptKey` for a given
  repository, forge account, pipeline and provider attempt (R4005). This is the SHA-256
  digest used to bind the explanation. Never return the raw attempt or the account binding.
  Older records and clients may lack this optional field. The provider discriminator uses
  `run_attempt`, then `updated_at`, `completed_on` or the run UUID, in that order.
  A provider update can therefore invalidate a summary without a full rerun.
- **Explain failure** ("Ask <agent> to explain"): runs an ephemeral session of `ci_agent_id` with
  only read tools, the failed jobs' log tails (≤ 32 KiB) and the commit message; the final answer
  is stored in `pipeline_explanations` and becomes `Pipeline.failureSummary`. Its model calls are
  recorded with purpose `explain-failure` (L21). Without a `ci_agent_id`, the button reads
  "Choose an agent" and opens the project settings.

### 5.10 Issues

- GitHub issues (pull requests filtered out) and GitLab issues; label `hue` = OKLCH hue computed
  from the label colour hex; comments paged.
- `assignIssue`: imports the issue as an unassigned task, creates a worktree with that `taskId`, opens
  a coding session there that is the task's conversation for this agent and writes `issue_links` with
  it, then assigns the agent, which starts its run in that session (a user-started run, L17 §5.13).
  The task comes first so that a retry finds the worktree by its task (R4229). An archived or
  unknown agent is refused before the first step. `Issue.assigneeAgentId` comes from `issue_links`. Koda does not
  change the forge issue's assignee. One composition adapter runs this order, so no task code creates
  a worktree. A failure after the worktree leaves the session in place and reports it, and a retry
  continues with the existing import (R4129).

R3303. The optional `assignmentAvailable` boolean on `code.getIssue`
reflects whether the work import service can receive the issue. It describes
availability only. The command must still check the selected issue, project,
account and agent. Keep the command registered when the producer is absent
and refuse the request before any side effect. The browser mock can create
a fixture assignment.

### 5.11 Agent roles per project

Record the ephemeral model purpose with the queued plan run (L06 §2.3, R2389).
A retry of the model call keeps the original classification.

`reviewer_agent_id` feeds "Ask <agent> to review" and `TaskDevelopment.pull.reviewerAgentId`: the
review run reads the PR diff and posts a `comment` review through the profile's account (never
`approve`, which would be self-approval for agent-opened PRs); its model calls are recorded with
ledger purpose `review` (L21, R22). `ci_agent_id` feeds "Explain
failure" and is the fallback for "Fix checks". Both default to null; the UI hides the action until
one is chosen. These replace the hard-coded `juno`, `bolt` and `rune` in the Code screens.

Use one transaction to attach the user message, mark the session tainted
and queue the run. Quote the forge payload with the L08 envelope before
writing it. Reuse only the selected agent's active, visible coding session
on that worktree. Review and explanation each create a hidden plan session.
Only the final completed text for that run can be posted or stored. An
aborted caller cancels the pending hidden run (R2395).

### 5.12 Polling, ETags and rate limits

The local window's status subscription identifies a visible repository
and optionally its selected pull or pipeline (L22 §5.2, R2374). This is a
scheduling hint. Every request still needs the current account, project
and network authority.

Each visible client holds a separate subscription. Releasing the last one drops its
foreground demand. Start the timer only after Core composition. Verified deliveries
trigger a canonical reread to populate the cache. Search
documents use `pull`, topic `pulls`, key `<repoId>#<number>` and the repo as parent.

| Resource                                                             | Interval when visible           | Background                                             |
| -------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------ |
| Checks / pipeline of the shown PR or pipeline while running          | 10 s                            | 60 s while a session's worktree has a running pipeline |
| PR list, issue list, pipeline list of the shown repo                 | 60 s                            | 5 min for repos with open Koda PRs, else none          |
| Open pull and pipeline list for the branch in the status bar (R4426) | 60 s, and 5 min for the PR list | none                                                   |
| Single PR detail / timeline                                          | 30 s                            | none                                                   |
| `git fetch`                                                          | —                               | setting `git.autoFetch` (L26)                          |
| Resources an enabled L18 trigger needs (incl. releases)              | —                               | 60 s (L18 §5.7 owns the interval rules)                |

- **List windows (R4071).** A list of pulls, issues or pipelines never needs the whole history. Ask
  the provider for the wanted state, with the latest update first (pipelines: newest first), and read
  pages of 100 only until the requested page is full. `nextCursor` is set while the provider has
  more. One request reads at most 30 pages. Bitbucket allows 50 pull requests for each page, so ask
  it for pages of 50 and read at most 60 (R4078). A cursor is bound to the entries already
  delivered, so a change among them ends the listing and later growth does not.
- A poll reads one page of latest changes. When the provider has more, it also reads up to 300 open
  entries, because an old one can still be open. Record what the cache does not hold. While a project
  is visible, the cache answers a list only when it holds every entry of it. Otherwise read the
  provider.
- Next pages (R4075). Use GitLab's documented page number. Otherwise follow the provider's link only
  when it keeps the host, the scheme, the path and every parameter that Koda sent, and carries no
  credentials. A provider may add parameters of its own.
- Files, jobs, comments and checks of one object are useful only when complete. More than 3,000 fail.
- GitLab lists pipelines without commit messages. Read each commit once, at most 20 for one list, and
  leave the rest blank until the next refresh.
- Every GET sends `If-None-Match`/`If-Modified-Since` from `forge_objects`; 304 keeps the cached
  payload (GitHub does not count 304s against the rate limit).
- Read `x-ratelimit-remaining`/`x-ratelimit-reset` (GitHub) and `RateLimit-Remaining`/
  `RateLimit-Reset` (GitLab): below 10 % remaining, all intervals use the background column; at 0,
  polling stops until reset and `forgeStatus` is `rate-limited`. Secondary limits (403/429 with
  `retry-after`) wait `retry-after` + up to 5 s jitter. A header stops an account for at most one
  hour, the window of the vendors, and a stored time further away does not count (R5756). At most 4 concurrent requests per account.
- Mutating commands invalidate the affected rows and poll them once immediately.
- L18's `EventSource.poll(resource, etag)` (§3.2 ports) is served from the same `forge_sync`
  rows, so a resource polled for the UI and for a trigger is fetched once; the first poll after a
  trigger is enabled stores a watermark and emits nothing (L18 §5.7). The 10 s tick of a visible
  view stays separate from L18's poll interval and spends the same rate-limit rows. L18 implements
  the same port for account sources (R4128).
- **Webhooks** (R69). When the user has a reachable address (L18 §5.7.2), L18 registers a
  repository webhook through `EventSource.registerHook` (GitHub `admin:repo_hook` or a fine-grained
  token with webhook permission; GitLab Maintainer; Bitbucket repository admin), or shows the
  manual steps when the token cannot. A verified delivery (L18 checks the `github`, `gitlab` or
  `bitbucket` signature scheme) reaches `EventSource.ingest`, which refreshes the affected
  `forge_objects` rows (so the UI updates without waiting for the next poll) and emits the forge
  event with the dedup key of §3.6's table, which polling builds the same way; the occurrence is
  dropped if either path already emitted it. While a hook is verified, the
  background column of the table above uses L18's reconcile interval instead.

### 5.13 Terminals

[ADR 0139](../../adr/0139-terminal-channels.md) defines host ownership (R2480–2481).
The standalone Core forks a Node child lazily and uses private IPC. Desktop
uses a fresh MessageChannel for every PTY epoch. Main releases the window
visibility and close handlers when the window closes or that host exits
(R3902). A disconnect ends every handle from that generation. The host
waits for its parser to drain before reporting exit and keeps the screen
until the final read. Terminal PTYs never provide a path around a tool's
sandbox.

A pause must not outlive the process: node-pty closes the terminal 200 ms
after the exit and drops what it has not read. While paused, check the
process every 40 ms and lift the pause once it is gone. On macOS and Linux
the host also keeps the child's side of the terminal open until then. Without
it, the end of the stream overtook the last output in about one of nine short
commands (R4080).

Ending a terminal ends its whole session. An interactive shell puts each
background job in a process group of its own, so a signal to the shell's
group leaves `npm run dev &` running with its port. List the session on
Linux and the holders of the terminal on macOS, and end the shell last. A
program that moved to a session of its own, such as a tmux server, is no
longer part of the terminal (R4081).

ConPTY may reject a resize after the process exits while its output pipe
is still draining. Ignore that late resize and wait for the final output
and exit event (R3900). Report a missing native exit code as `null` and
keep sibling PTYs on the same channel running (R3901).

- **PTY host process** (edge#16). Local PTYs (`node-pty`, ConPTY on Windows) and every terminal's
  `@xterm/headless` instance live in a dedicated `pty-host` process, not on the Core thread: an
  Electron utility process forked and supervised by main, connected to the Core by a MessagePort
  (L01). It runs on Electron's own utility-process Node, so it does not depend on the `RunAsNode`
  fuse. Intake cap 5 MiB/s per terminal: above it the PTY is paused until the parser catches up.
  If `pty-host` crashes, its terminals become `exited` with saved scrollback and main restarts it
  (L01 backoff). A standalone Core forks the top-level `pty-host.js` entry. Resolve the
  worker from the bundle layout even when the caller is emitted under `chunks/`.
  A terminal started over dev attach exercises this path without supplying an entry (R3292).
- On hosts, PTYs are L24b §5.6's PTY variant (an exec channel with `pty-req` and the fixed exec
  string, never a shell channel); both kinds sit behind
  `Workspace.spawn(argv, { pty: { cols, rows }, cwd, env })` (L08 §5.7). On agentless hosts with
  `tmux`, a terminal runs inside `tmux new-session -d -s koda-<trm id>` and is attached through the
  channel, so it survives a link loss (§4.3). Shell: the user's login shell (`$SHELL -l`; Windows
  `pwsh.exe`, else `powershell.exe`).
- User terminals start from the L03 base child env; because the shell is a login shell, the user's
  own profile scripts rebuild their PATH and tools as in any terminal. Koda adds
  `TERM=xterm-256color` and never injects secrets. Agents do not read user terminals; agent shell
  commands use the L08 shell tool.
- `pty-host` keeps each terminal's screen in an `@xterm/headless` instance (scrollback from the
  setting `terminal.scrollback`, L26) so a renderer reload reattaches
  with `code.attachTerminal({ after })`:
  the Core sends a serialised snapshot when the client's `seq` is older than its 1 MiB replay
  buffer, else the missed chunks.
- Output is coalesced into chunks of ≤ 16 ms or 64 KiB. When a client lags more than 2 MiB the PTY
  is paused (`pause()`/`resume()`), never dropped.
- Local PTYs do not survive a Core or `pty-host` restart: terminals become `exited` with their last
  2 000 lines saved; "Restart" opens a new shell in the same cwd. Host terminals with tmux survive a
  link loss as `lost` and reattach (§4.3); closing one kills its tmux session, so none is left
  orphaned on the host.
- Limits: 20 terminals per worktree, 64 in total; input ≤ 64 KiB per write.

#### 5.13.1 Session lifetime (R2482–2484)

A desktop spawn may wait up to ten seconds for port delivery (R2487).
If the caller cancels a pending create or restart, do not post it to a
newly connected host. Detach the caller's cancellation signal before announcing
the new process so a disconnect leaves a running shell intact (R3904). Never
redispatch an earlier generation's request after a crash.
Restart (R2384) takes the id of an exited tab. Recheck its workspace, host
and canonical cwd and open a fresh user shell with the same size and title.
The launch does not replay setup, archive, sign-in arguments, environment,
prefill or device grants. Retain the exited screen until the new PTY starts.
A restarted view carries the change sequence of the new running transition
as `generation`. Resume from a cursor only for the same generation. A
different or missing generation after restart receives a fresh snapshot.
A terminal row reserves a tab until close. Metadata publishes on the collection
and its entity topic together. Keep byte delivery on the attach stream.
An identified reader acknowledges numeric cursors per L01. Subscribe before
reading the screen so a racing write belongs to either the snapshot or the
next batch. A client keeping its screen can request incremental replay using
the last consumed sequence. Other readers omit the cursor.

Save a bounded, redacted checkpoint after output and on exit. If a capture
fails, keep the last accepted screen. Only a live reader may fall back to
the bounded output replay (R3906). A hard crash can lose output after the
last checkpoint. A sign-in tab has only live output, never a durable screen.
No device can read a CLI sign-in. Reject a prefill
containing control characters. Remote execution requires a matching Workspace.

#### 5.13.2 Device input (R3480–R3482)

A device writes only to the process reviewed by the desktop. Match the
current device authorization and live PTY even when a restart keeps the
tab id. End input as soon as the process exits or is stopped, before its
last screen is saved. A delayed decision cannot follow a restart. The
desktop can end a single device's input or all input on a terminal. This
also cancels matching writes still waiting for an answer.

Create and restart require separate desktop decisions. An input grant
never authorizes kill or close. Closing an exited tab needs no decision.
For a live terminal, review the close separately and reject it if the
process changes. A request of a device becomes a `remote_call`
approval whose card shows the terminal and the number of bytes, never the
bytes. No answer in time gives the device `remote.call_expired`, and every
other end `remote.call_denied`. Input also ends when the last connection of
the device closes (L24 §3.4, R4754). Keep the simulated terminal, host and device peers in test fixtures (R3311).
The test environment includes a deliberately disallowed variable. Check that
it never reaches the child while scanning all Core sources under L03 AC 53.

#### 5.13.3 Host connection lifetime (R3560–R3562)

Only interactive user terminals use the host tmux session. Start one
detached session and attach a PTY client to its exact name. End the old
client's input grants immediately on disconnect, including replacement of
the connection to the same host. Finish saving its screen before attaching
another client. A detached reader gets no false exit event. Recovery
checks the host, worktree and cwd again and sends a fresh screen. If
the session is gone, report an exit with unknown status. Never recreate it
on reconnect. A failed probe leaves the terminal lost for a later attempt.

An open tab holds the connection to its host, so a lost link comes back by
itself. A new Core asks once for the host of each tab that it finds, and the
tab attaches to its session again (R4688). When the host does not answer, the
tab stays `lost` until the person connects the host.

The tmux server keeps the environment of the program that started it, and
gives it to every session that the person opens there later. Give the variables
of the host (L24b §2.2) to no command of tmux, because some of them are secrets. A
terminal without tmux, a sign-in and a script get them (R4685). Turn the status
line of the session off, because the tab has its own title.

An offline close publishes deletion without waiting for the host. Keep the private
cleanup record specified by ADR 0172. It cannot count toward the tab
limits, appear in history or be restarted. Retry on the original host and
forget it once the session is gone. Restore and import clear that authority.

#### 5.13.4 Desktop transport check (R3620)

Exercise the built Electron window with a disposable home and a fixed POSIX
peer launched by the actual PTY host. Keep the window test hook limited to
`code.attachTerminal`. Drive commands through the separate local desktop
port. Reload the window with the reader active and verify incremental replay
and a second response from the original process. After the 1 MiB history
rolls over, the old cursor must yield the current screen. Match the peer's
loopback listener by PID and port and check removal on close within the AC 18
deadline. The sustained throughput and Core latency checks remain in L27 B24.

#### 5.13.5 Host login listeners (R3730–R3732)

A runtime sign-in can supply a private callback binding to
`spawnForSignIn`. Only a direct host login uses it. An installer prefill
and a local login cannot request a forward. Keep host sign-in terminals
out of the shared port list and ignore output hints from those terminals.

Use the current connection without tmux. Poll `listListeningPorts` on
the spawning Workspace every second with only the PTY root PID. The
host adapter supplies the host id, root PID, process group and bind
address for each listener PID. Only `127.0.0.1` and `::1` qualify.
The forward belongs to that terminal and connection until the process
stops, a new observation invalidates it or the runtime closes. Cancel
before draining terminal output. Never forward the sign-in to a device.
See [ADR 0180](../../adr/0180-host-sign-in-callbacks.md).

### 5.14 Port detection

- Listening TCP ports owned by processes in each terminal's process tree (and by agent shell
  background processes, L08): Linux `/proc/net/tcp{,6}` inode ↔ `/proc/<pid>/fd`; macOS
  `lsof -nP -iTCP -sTCP:LISTEN -a -p <pids>`; Windows `Get-NetTCPConnection -State Listen` with
  owning PIDs, served by one persistent PowerShell helper process started on first need (not one
  spawn per sample). Interval while the window is visible and a terminal runs: 3 s on Linux
  (`/proc` reads, no spawn), 10 s on macOS and Windows; 15 s when hidden; never when no terminal
  runs. A `http://localhost:<port>` line in output triggers an immediate sample. All of this goes
  through `Workspace.listListeningPorts(pids)` (R24).
- `label` = process name (`node`, `vite`, `python`). Results feed `StatusSnapshot.ports` (L22) and
  emit `ports.changed`. Ports on hosts come from L24b's detection and are merged into the same list
  with `hostId` and, when L24b has an open forward, its `localUrl` (L22 reads this one list).
- On a host the same rule holds: only what a terminal of Koda or a background job of an agent there
  listens on (R4687). A terminal in tmux counts from the panes of its session, because its program
  belongs to the server of tmux. Every host is asked on its own, every 5 s, over the link that is
  up. A slow host holds up no other, and nothing connects a host for this.

A terminal sample carries a process label and PID when available. Port
observations never grant network access. Return null on probe failure, and
an empty list after the last owner exits. Count live PTYs for the status
bar and quit decision. Exclude Koda listeners and notify status subscribers
when availability changes even without an output event (R2382).
Windows keeps the PID of a dead parent and reuses PIDs. Count a process as a
child only when it was created after its parent, and skip a listener whose
process is no longer in the list (R4084).
Retire each PID on process exit, even while the last screen or a tmux
check is pending. Ignore late hints and removal from a previous owner of
the same terminal ID (R3907).
When the last owner leaves or the Core drains, interrupt the local helper
before waiting for its output. Reap a helper that finishes starting after
cancellation. A later owner can start a new sample. Release does not need
a clock tick or a reply from the old helper (R4007).
Job roots require a matching open
process row. Do not poll an idle workspace (R2485–2486).

### 5.15 Coding sessions tied to worktrees

- A coding session is a conversation of kind `session` with `worktreeId` (L06). Its runs use the
  worktree path as cwd and directory scope (L09); its file and shell tools go through the same
  `Workspace` as the worktree.
- Before dispatch, including a plan or a resumed turn, verify that the
  checkout still belongs to the approved project and compare the current
  Git configuration with the signed review. Bind its supported remote
  hostnames to this run until the driver leaves. An edit during a turn
  cannot add hosts to this set (L09 §5.11, R2364).
- At most one run with write-capable tools runs per worktree at a time; others queue with the hold
  reason `worktree-busy`. Read-only runs (review, explain) do not wait.
  A project without Git is every file below its folder. So it shares one writer with each project
  that is inside its folder or around it on the same host (R5885, ADR 0212).
  Count the writer independently of model slots, including earlier moves in
  one scheduling transaction. A request for approval releases no write
  authority to another session. A plan run claims no writer (R2354).
  A pending end snapshot or rewind restore also holds the checkout across
  conversations through the final database write (R2361, ADR 0141).
  The panel joins that same writer queue. An edit requested after the run
  becomes terminal waits through driver teardown and the end checkpoint.
  Pending work inside the closing driver can still drain (R3960).
- `Worktree.sessionIds` includes the sessions of live conversations on this worktree,
  newest first. Omit tombstoned conversations and their runs immediately, even while
  their transcript remains in the retention window.
- A new coding conversation, its deletion, a new session, a queued run and each
  run transition invalidate the owning project in the same transaction. This
  includes read-only runs. A changed pull in the forge cache also invalidates
  its project, including when only checks changed. Re-reading identical data
  adds no change (R4000, L30 §5.6).
- `Worktree.status` derivation, first match: any run `waiting_approval`/`waiting_input` →
  `needs-you`; any run `running`/`queued` → `working`; latest run `failed` → `failed`; latest run
  `completed` within 24 h → `done`; else `idle`.
- `Worktree.pullRequestNumber` and `checks` come from the forge cache for the branch's open PR
  (`passing` / `failing` / `pending` from `overallChecks`).
  Look up an open or draft pull in the selected endpoint and account.
  For a worktree created from a pull, use its number in that scope because
  the generated branch can differ from the source branch. Without a match,
  omit both fields and retain the checkout's fork provenance (R3981).
  A pull whose source is another repository carries `fork: true`, also when
  that repository was deleted. Its branch name belongs to the other
  repository, so match it by number only, here, in the panel and in the
  cleanup of §5.4. Offer no branch deletion for it (R4057).
  A failed or cancelled check takes precedence over running or queued checks.
  Omit the summary when the check list is empty (R3982).

### 5.16 External trackers and providers in the types

| Value                                             | Decision                                                                                                                                                        | Reason                                                                                                                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Issue.source` / `Task.source` `github`, `gitlab` | native (this document)                                                                                                                                          | deterministic REST connectors                                                                                                                                                       |
| `linear`, `jira`                                  | task sources owned by L17 (R69): `Task.source` `linear`/`jira` through L17's import and opt-in two-way sync; agents also reach them through the L16 integration | the Code screen's Issues tab lists the forge's issues of the repo; a Linear/Jira issue linked to a task that has this repo (`Task.repoId`, L17) appears there with its source glyph |
| `GitProvider 'bitbucket'`                         | native forge (§5.7)                                                                                                                                             | L16 Bitbucket connector (R64)                                                                                                                                                       |
| `Host.kind 'cloud'`                               | not produced (L24b)                                                                                                                                             | no Koda cloud                                                                                                                                                                       |

### 5.17 Limits summary

| Item                         | Value                                         |
| ---------------------------- | --------------------------------------------- |
| Projects                     | 200                                           |
| Paths per stage/unstage call | 5 000                                         |
| Diff per file                | 1 MiB / 5 000 changed lines, then truncated   |
| Changes listed per worktree  | 10 000 (more → `truncated` flag on the state) |
| Review note body             | 20 000 chars                                  |
| PR list page                 | 30                                            |
| Job log in view / stream     | 64 KiB tail / 10 MiB                          |

### 5.18 Project approval and review state

A desktop review includes the canonical folder identity, Git review and
the worktree sharing and script configuration. A new trust decision clears
script approvals. Signing binds the repository id and path to the Git hash
and both approved script hashes. A missing, revoked or mismatched signed
folder grant disables execution even if the cached row says trusted (R2441).

A profile undo token belongs to one client for 30 seconds and one unchanged
set of identities and assignments. It does not survive a restart (R2442).
A review note records the checkout or cached pull head when available.
The session receives only selected notes of the specified scope. Acceptance
precedes recording the session id and sent time (R2443).
For local notes recheck the head and line, using the working diff first and the
staged diff next. Send quoted excerpts to the active agent or the configured
reviewer. Refuse a mismatched repository or stale line before dispatch (R3232).

### 5.19 Checkout and panel operations

Only branch and issue creation can fall back to a local ref, when the
remote does not answer or refuses the sign-in (R4087). A checkpoint uses its local ref without fetching.
For a pull, validate the remote and head before fetching. Compare the
fetched commit with the forge result before creating the branch. A mismatch
therefore leaves no local branch to roll back. Use the full resolved object
id for checkout. The create command publishes intermediate worktree states
and returns the observed final view after setup. A nonzero setup exit leaves
a usable worktree and a failure event. The result includes warning codes
`offline` for such a fallback to a local ref and `copy_limit` when a
sharing limit stops the copy (R2444).

Bulk stage, unstage and discard use a NUL-delimited literal pathspec file
on stdin. Unstage resets only the specified index entries. Panel commit
and push reserve the pending command receipt durably before dispatch. A
lost receipt response cannot cause an automatic second push (R2445).
Read the per-ref status from `git push --porcelain`. A non-fast-forward
rejection returns `git.rejected_non_fast_forward` without retrying, forcing
the update or publishing `branch.pushed` (R3984).

On recovery, interrupted setup becomes failed without running the script
again. Refresh worktree membership against Git on open and prune stale
metadata at the first trusted open. A registered checkout that survived
an interrupted add becomes ready. A live user terminal blocks cleanup. Removing a project
revokes only its own signed decision, including when it is temporarily
ineffective, and preserves the user's checkouts (R2446).

### 5.20 Large status listings

When porcelain or numstat output contains more than 2,000 NUL records
or exceeds 1 MiB, parse it on a worker with an empty environment, a
bounded heap and a 15-second deadline. The same parser serves small
requests in Core. Status, diff lookup and discard use the same rule.
Cancelling a request stops the worker. A worker failure never retries
large input on the main thread (R2447).

### 5.21 Checkpoint identity

Before restoring, match the resolved start tree and the requested end
tree to retained records in the same checkout. They may belong to
different runs in a multi-turn rewind. A moved start ref, expired record
or missing endpoint yields `rewind.no_checkpoint`. Preserve a ref to each
retained session's end tree, even when older rows name only the start
ref (R2448). Keep the exact recorded end ref when available (R2362).

### 5.22 Git child environment

Git receives `GIT_INDEX_FILE` only for a Core-owned alternate index.
The Git consumer also accepts `GIT_LFS_SKIP_SMUDGE` for transfers that
must leave LFS pointers in place. Both names belong to the central L03
Git allowlist. The checkpoint fixture uses that policy directly (R2449).
A command that rewrites the working tree (`restore`, `stash`, `switch`,
`worktree add`) omits it, so the user's global filter returns the content
already stored in the repository. An absent object keeps its pointer. Give
the filter an endpoint that cannot answer, so none of these commands
downloads anything. A repository that sets its own LFS transfer program,
option or HTTP setting receives pointers alone (R4051).
The first Git LFS call in a repository writes `lfs.repositoryformatversion = 0`
to its configuration. That entry is outside the reviewed configuration, so
it does not ask for a new confirmation. Any other value is inside (R4056).

## 6. Failure and recovery

| Failure                                                       | User sees                                                                                                                                                                | Retry                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| git missing or < 2.39                                         | "Install git 2.39 or newer" on add                                                                                                                                       | after install                       |
| A procedure that needs Git, in a project without a repository | "This folder has no Git repository that Koda can use." The screens say it once and do not ask                                                                            | after `git init`                    |
| Untrusted repo action                                         | trust dialog                                                                                                                                                             | after trusting                      |
| Fetch fails at worktree creation (offline or sign-in refused) | worktree created from the local ref, warning toast                                                                                                                       | next fetch                          |
| Push rejected (non-fast-forward)                              | `git.rejected_non_fast_forward` with "Pull and retry" guidance; no automatic force. The panel offers "Replace the remote branch", never for the default branch (R5638)   | user                                |
| Push auth fails                                               | `git.auth_failed`; the next forge read checks the account (L16) and may mark it `expired`                                                                                | after reconnect                     |
| Hook failed on commit                                         | `git.hook_failed` with the last 2,000 characters of the hook's output below the message; an agent gets only the code, because the text comes from the repository (R4087) | user                                |
| Signing failed                                                | `git.signing_failed` (e.g. pinentry needed)                                                                                                                              | user                                |
| Forge 401                                                     | tabs show "Sign in again" (deep link to the account, L16)                                                                                                                | after reconnect                     |
| Rate limited                                                  | header chip "GitHub limit — resets 14:32"; cached data shown                                                                                                             | automatic at reset                  |
| Merge refused (head changed / not mergeable)                  | merge box returns to its computed state with the error                                                                                                                   | user                                |
| Host offline (`host.disconnected`)                            | project rows dimmed, git actions disabled, runs `held:offline`, tmux terminals `lost`                                                                                    | on `host.connected`                 |
| Ref, branch or URL injection attempt                          | `git.invalid_ref` / `git.url_refused`; nothing runs                                                                                                                      | —                                   |
| Credential asked for another host                             | `git.credential_host_mismatch`; no token sent                                                                                                                            | —                                   |
| SSH key needs a passphrase / agent missing                    | `git.ssh_auth_failed` with "load the key into your SSH agent" guidance                                                                                                   | user                                |
| `.git/config` or hooks changed since trust                    | `code.git_config_changed`; dialog shows the changed keys and hooks                                                                                                       | after `confirmGitConfig`            |
| Checkpoint over its 2 s deadline                              | none here; L06 records `rewind.no_checkpoint` for that run                                                                                                               | next run                            |
| Watch limit reached (`ENOSPC`)                                | one-time hint; 5 s status polling for that worktree                                                                                                                      | automatic                           |
| `pty-host` crash                                              | its terminals `exited` with saved scrollback; Restart available                                                                                                          | main restarts it                    |
| Worktree folder deleted outside Koda                          | `missing` state                                                                                                                                                          | Recreate / Forget                   |
| Core crash during a run's commit/push                         | commit: state reread from git; push: outcome unknown → `ls-remote` check, then confirm (L06)                                                                             | user                                |
| PTY spawn fails                                               | terminal `exited` with `terminal.spawn_failed`                                                                                                                           | Restart                             |
| Push from a fork PR worktree                                  | `git.pr_from_fork` with guidance; nothing pushed                                                                                                                         | —                                   |
| LFS repository, `git lfs` missing                             | `git.lfs_missing` with install guidance                                                                                                                                  | after install                       |
| Repository-local transport key in an untrusted repo           | fetch runs without Koda's credential (fails `git.auth_failed` on a private remote) or `git.url_refused` (L08 §5.12)                                                      | after trusting or fixing the config |
| "Open file" on an executable                                  | the file is revealed in the folder, not opened                                                                                                                           | —                                   |
| Trust while the vault is locked or unavailable                | `vault.locked` / `vault.unavailable`; the vault screen opens                                                                                                             | after unlock or setup               |

## 7. Security

| Threat                                                                                                                                                                                                                                                 | Control                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code execution or credential redirection from repo config (every key of L08 §5.12's git program-key list: `core.fsmonitor`, `core.askPass`, `gpg.*.program`, filters, merge and diff drivers, `http.proxy`, `url.*.insteadOf`, hooks…), trusted or not | L08's hardened invocation on every Koda git call, driven by that one list; hooks and merge drivers only in an `execute`-class call in the sandbox; repository-local configuration + hooks hash re-confirmed before commit, push, fetch and pull; script hash approval (§4.1, §5.1, §5.4, §5.6). Agent writes inside `.git` follow L09 (R38): file tools never write there, the sandbox blocks git config and hooks, a shell write to git config asks |
| Argument or URL injection (`--upload-pack=…`, `ext::sh -c …`, `file://`)                                                                                                                                                                               | `--end-of-options`/`--`, leading-`-` and ref-format rejection, URL scheme allow-list, `protocol.ext` off, `protocol.file.allow=user`, no submodule recursion (§5.1)                                                                                                                                                                                                                                                                                  |
| Token leakage through git                                                                                                                                                                                                                              | credential helper with a per-call dir; token only for the account's forge host and port; none under repository-local transport keys in an untrusted repo; never in argv, config or env, except L24b tier 2 (the git child's env, stated on the host card) (§5.6)                                                                                                                                                                                     |
| Fork PR commits pushed onto a base-repository branch                                                                                                                                                                                                   | fork PRs always get `<prefix>pr-<number>`; push from a fork worktree refused `git.pr_from_fork` (§5.4)                                                                                                                                                                                                                                                                                                                                               |
| "Open file" running an executable from a review                                                                                                                                                                                                        | L14 §5.10 executable test; executables revealed, never opened (§5.5)                                                                                                                                                                                                                                                                                                                                                                                 |
| Agent pushing or merging without consent                                                                                                                                                                                                               | `publish` class → L09 decision; merge and force push always ask in `ask`/`auto-edit` modes                                                                                                                                                                                                                                                                                                                                                           |
| Stolen paired device opening, typing into or ending a terminal                                                                                                                                                                                         | `createTerminal`/`restartTerminal`/`writeTerminal` confirmable only at the desktop (**D**, §3.5); the write grant is in memory, per device and terminal, ≤ 8 h, ended by exit, restart, revoke, Core restart or "Stop remote input" (L24 §3.4); closing a running terminal needs an approval (§3.5)                                                                                                                                                  |
| Prompt injection via PR comments, issue bodies, CI logs                                                                                                                                                                                                | delivered as untrusted quoted content; taint per L09                                                                                                                                                                                                                                                                                                                                                                                                 |
| Path traversal in shared-file lists                                                                                                                                                                                                                    | entries resolved and kept inside the repo root                                                                                                                                                                                                                                                                                                                                                                                                       |
| Port scan abuse                                                                                                                                                                                                                                        | only ports of Koda's own process trees are reported                                                                                                                                                                                                                                                                                                                                                                                                  |
| Terminal output flooding the Core                                                                                                                                                                                                                      | PTYs and parsing in `pty-host`; 5 MiB/s intake cap per terminal (§5.13)                                                                                                                                                                                                                                                                                                                                                                              |
| Discard as data loss                                                                                                                                                                                                                                   | untracked files go to trash, kept 7 days on hosts                                                                                                                                                                                                                                                                                                                                                                                                    |
| Self-approval                                                                                                                                                                                                                                          | refused (§5.8)                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## 8. Performance

- `code.sourceControl` ≤ 150 ms for 1 000 changed files on a local SSD (porcelain v2 parse in a
  worker for > 2 000 entries).
- `code.diff` parses incrementally. The UI must receive the first byte of a 1 MiB
  diff within 100 ms. The [Core measurement](../../../src/core/api/compose/m6-diff-reply.test.ts)
  times the complete in-process reply for a patch of exactly 1 MiB, including Git
  headers. Record first use and 20 warm samples separately. Measure delivery to the
  UI over the desktop transport as a separate check (R3592). The
  [window measurement](../../../e2e/electron/code-panel.electron.ts) validates
  all 1,000 changed paths and the returned patch content. It times receipt in
  the renderer, excluding painting and test-runner communication (R3269).
- Status refresh coalesced (300 ms debounce, at most one git status per worktree in flight).
- Forge lists answer from `forge_objects` immediately and refresh in the background.
- Terminal output reaches the renderer within 1 frame of coalescing; idle terminals cost no timers.
  Terminal parsing runs in `pty-host`, so a flooding terminal cannot stall Core RPC.
  [The burst test](../../../src/core/host/pty.test.ts) uses the injected clock to
  verify delivery to the parser within 16 ms of the first short chunk. A second
  chunk does not restart the timer. Explicit flush and disposal cancel pending
  work (R3322). Measure real client delivery separately under B24.
- Checkpoint ≤ 2 s p95 on a 100 000-file repo with a warm index (new L27 budget); enforced by a
  deadline (§5.6).
- Port sampling stops when no terminal runs; watchers are attached only to visible/active
  worktrees.

Read porcelain and effective Git configuration afresh on each request. Prefer the remote
base. If it has no common ancestor and the checkout is on the local base branch, its
reported commit is already the local merge base. With no upstream, a merge base equal to
HEAD means zero commits ahead. When the index matches that base, reuse the working
numstat for the worktree totals within this refresh. When the base is HEAD and all
changes are staged modifications, the staged numstat alone also gives the totals.
Keep counts separate for a mixed index. If the history tip disagrees with porcelain
or a modification disappears from its reported side of the index, repeat the reads
once before publishing. A second mismatch fails with `code.hash_stale` (R3530, R3532).

For a per-file diff, first ask for porcelain scoped to that literal path. An apparent
addition or deletion can be one side of a rename. Resolve it against the full listing
before selecting the staged or working entry. Check both paths before reading a
rename patch (R3531).

Panel refresh and per-file queries serialize their porcelain commands per worktree.
The working numstat can run while Git resolves the merge base. For an unstaged,
contained regular file, the patch can run alongside its path lookup. Use it only
after verifying the selected change. Discard it on a rename or an untracked file.
If the working file's identity or metadata changes during the read, reject the
patch with `code.hash_stale`.
Both reads must finish before the request returns, including on failure (R3533).

The [local test](../../../src/core/api/compose/m6-code-latency.test.ts) records first and
warm timings as defined in [L27 §5.1](L27-performance.md#51-runner-classes-and-workloads).

## 9. UI mapping

| UI                                                                         | Source                                                                                                                                                                                          |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services.code.hosts/repos/repo`                                           | `code.listHosts`, `code.listRepos`, `code.getRepo`                                                                                                                                              |
| `services.code.gitProfiles` + `shared/git-profiles` store                  | `code.listGitProfiles` and profile commands (pure rules in `lib.ts` stay and are reused by the Core)                                                                                            |
| `useRepoGitProfile` / header picker                                        | `code.updateProject({ gitProfileId })`; Undo = a second call with the previous value                                                                                                            |
| `services.code.sourceControl`                                              | `code.sourceControl` + `code.diff` per file                                                                                                                                                     |
| `changes-store` staging/discard/commit/push/createPr                       | `code.stage`, `unstage`, `discard`, `commit`, `push`, `createPull`; `commitStage()` fed from Core state; `nextSha` and simulated commits removed                                                |
| Notes (`addNote`, `deleteNote`, `sendNote`)                                | `code.addNote`, `deleteNote`, `sendNotes`                                                                                                                                                       |
| `ReplaceRemote`                                                            | after `git.rejected_non_fast_forward`: `code.push({ forceWithLease: true })`, after a question that names the commits of the remote that would go (R5638)                                       |
| `services.code.pullRequests/pullRequest`                                   | `code.listPulls`, `getPull`, `pullFiles`, `pullDiff`, `pullTimeline`                                                                                                                            |
| `review-store` merge/review/replies/resolve/requested                      | `code.merge`, `setAutoMerge`, `submitReview`, `replyThread`, `resolveThread`, `requestReview`                                                                                                   |
| `review-store.rerun/cancel` (simulated timers)                             | `code.rerunChecks`, `code.cancelPipeline`                                                                                                                                                       |
| `review-store.assign` (issues)                                             | `code.assignIssue`                                                                                                                                                                              |
| `services.code.issues/issue`, `pipelines/pipeline`                         | the matching queries; `use-streamed-log` → `code.jobLog`                                                                                                                                        |
| `ExplainFailure`, `CheckRow` "Fix with", `ConversationTab` "Ask to review" | `code.explanation` stream, `code.fixChecks`, `code.requestReview({agentId})`                                                                                                                    |
| `services.code.terminals`                                                  | `code.listTerminals` + `code.attachTerminal`                                                                                                                                                    |
| Settings → Git rows                                                        | `git.branchPrefix`, `git.autoFetch`, `git.worktreePath`, `git.coAuthor`, `git.draftPrs`, `git.autoCleanupWorktrees`, `git.projectsFolder`, `terminal.scrollback`: values from L26, effects here |
| Changes "Stash" dropdown                                                   | `code.stash`, `code.stashList`, `code.stashPop`                                                                                                                                                 |
| Diff header "Open file"                                                    | `code.openInEditor`                                                                                                                                                                             |

UI changes required:

1. `SourceControlState.diffs` is removed; the diff viewer loads `code.diff` per selected file.
   `DiffFile` gains `binary?: boolean` and `truncated?: boolean`; `SourceControlState` gains
   `truncated?: boolean`.
2. `PullRequest.files` is removed from list/detail payloads; the Files tab pages `code.pullFiles`
   and loads `code.pullDiff` per file; `comments` pages through `code.pullTimeline`.
3. `TerminalSession.lines` is replaced by a byte stream: `TerminalView = { id, title, cwd, kind,
state, exitCode?, hostId?, remoteInput? }` with `state` including `lost` and `reattaching` (shown as "Reconnecting
   to <host>…"); `remoteInput` lists the live remote-input grants (`{ deviceId, deviceName, until }[]`,
   from L24's `RemoteInput.listForTerminal`) and the terminal header shows the device name with "Stop
   remote input" (`remote.endInputGrant`, L24 §3.4); `TerminalViewport` renders with `@xterm/xterm` and `@xterm/addon-fit` (R2353)
   and supports input, resize, split and clear (clear is client-side).
4. Hard-coded `bolt`, `juno`, `rune` in `PipelineDetail`, `ExplainFailure`, `ConversationTab`,
   `CheckRow` and `CiCard` read the project's `ciAgentId` / `reviewerAgentId` / fix agent (§5.9,
   §5.11); a project settings menu (sidebar project `⋯` → "Project settings") picks them, plus
   trust state and setup/archive script approval.
5. `ExplainFailure` drops its fixed 1.1 s "thinking" timer and shows typing until the stream ends.
6. Issues list shows forge issues plus Linear/Jira issues of this repo's tasks (§5.16) with their
   glyphs. The profile dialog offers Bitbucket.
7. Worktree creation dialog (from the sidebar project menu and the issue drawer): name, start ref or
   issue/PR, agent to start; "Remove worktree" with dirty/force and delete-branch options; a
   `missing` worktree row with Recreate/Forget.
8. Header chip for `forgeStatus` (`no-account`, `expired`, `rate-limited`, `offline`).
9. Running GitHub jobs show the step list with "Log available when the job finishes"; GitHub
   pipelines show derived stages with the "Stages inferred from the workflow file" marker, or one
   stage "Jobs" when derivation failed.
10. Stash dropdown gains a list with "Apply and drop" (pop); the diff header's "Open file" calls
    `code.openInEditor`.
11. Trust dialog lists the repository-local keys of L08 §5.12's git program-key list with their
    values; a "Git config changed" dialog shows the diff before commit, push, fetch or pull can
    continue.
12. "Open file" is hidden for host worktrees and reads "Show in folder" for executables; a fork PR
    worktree hides Push and explains why; the terminal header shows "Remote input: <device> · Stop"
    while a remote-input grant is live (L24 §3.4); PR detail gains Close / Reopen
    (`code.updatePull { state }`).

### 9.1 Project navigation and identity

The project picker at `/code` lists every project through `code.listRepos`. Code commands
can carry a destination tab through this picker. An explicit worktree URL selects only a
member of that project. Registration and clone redeem one freshly selected directory
grant. An empty or cancelled picker issues no registration command. Profile changes use
the account id reported by Integrations. The Core reports profile usage and sign-in
state. Settings also project `git.projectsFolder`, `git.autoCleanupWorktrees` and
`terminal.scrollback` from the registered L26 settings (R2880–R2882).

A failed refresh of a project, checkout, pull request, issue, pipeline or list leaves its last
data and every open form in place, with the reason and Retry above it. Block a write that
depends on the failed read: merge, commit-panel actions, issue assignment and project trust.
`code.repo_not_found` still replaces the screen (R4090, L30 §5.6).

A project without Git (`git: false`) has two tabs, Folder and Terminal, and its name without an owner.
Every other address of it shows the Folder page, which says in one sentence why there are no changes,
names the repository around it or in it, starts a chat there, and offers `code.startGit` once, as a
quiet button (R5886).

### 9.2 Local review and checkout recovery

The project menu opens a local review that displays the previewed real path, Git entries,
the current configuration digest and setup and archive commands. Project trust binds the
review digest. Script approval binds one script at a time. After a stale hash, refresh the
preview and wait for the user to review again. A Git configuration confirmation never retries
the blocked operation. Show a missing comparison separately from an empty set of changes.

The new worktree form accepts a starting ref, issue or pull request and an optional agent.
A missing non-primary checkout offers Recreate by the same id or Forget. Removal is a
separate confirmation with independent, initially unchecked force and branch deletion choices.
Keeping a worktree after merge changes its own exemption. The project menu also selects the
reviewer and CI agent and the Git remote (R2883–R2884).

### 9.3 Source control

Read the exact project member before requesting source control. Keep staged and unstaged
entries separate by path and index, including the diff and syntax tokens. A new snapshot,
even for the same path, replaces its line tokens. Show binary, truncated and polling states.
The editor action needs a confirmed local host. A reveal-only path uses Show in folder,
and the completion message follows the actual result. Report copying a path only after the clipboard confirms the write (R2897).

Use the acknowledged worktree state for the primary action. Prefer a linked pull request
number. Otherwise follow open and draft pages until the branch matches or both lists end.
Offer View for a match. Offer Create only after both lists confirm absence. A loading,
unavailable or failed read cannot establish absence. Keep local actions available and offer
Retry for the failed read (R4043). Once the form has been offered, keep it mounted with its
text and focus while the lists refresh or fail. Disable Create until both confirm absence
again (R4094).

Preserve a failed draft and any edits made while saving. Fork checkouts never offer Push
or Commit and push. The stash menu uses Core indexes for Apply and drop. Chat, the
worktree panel and the branch popover read the same checkout and source control as
Changes (R2885–R2886).

Offer Discard only on an unstaged row. The command acts on working tree changes, so on a
staged row it could only fail or remove other edits of the same file. A staged change can be
unstaged first (R4093).

Unstage a renamed file by resetting both literal paths in one command.
Bulk unstage keeps the pair together at a batch boundary. A single-row
action preserves unrelated index entries (R3985).

In a session panel, show the file count and clean state only after a successful read for
that checkout. Show loading while the project or changes are pending, unavailable for a
missing checkout or unsupported query, and the reason and Retry after a failed read
(R4045). For a truncated list show the count as a lower bound (`N+`) with the partial-list
notice, and never report a clean checkout (R4096). Home follows the same rule (R4097).

### 9.4 Issue navigation

The issue drawer reads its own number even when it is outside the current filtered page.
The browser button uses the verified detail URL. Missing totals appear as a dash and
partial comment histories show their coverage. Only a confirmed assignment receipt
links to a newly created task and worktree. Independent worktree creation remains
available without task creation (R2887). Enable assignment only when the
connection advertises `code.assignIssue` and the current detail sets
`assignmentAvailable` to true. A missing or false value uses the existing
unavailable message (R3303).

On the web simulator, the task link must resolve to the same issue, agent
and task ID returned by assignment. A second assignment reuses that task.
Keep the worktree link and a link back to the issue. These are in-memory
fixtures. They do not establish that the work service has imported an issue
on the desktop (R3306).

### 9.5 Pipeline views

A live GitHub job displays steps until the job log is available. Inferred stages have a
visible marker. On a new log frame advance by its raw cursor, since the displayed text can
be redacted or stripped. Keep a 64 KiB tail. Request explanations through the project's
configured CI agent and display streamed deltas, saved summaries or a failure separately.
Use run targets for a GitHub workflow and job targets for individual retries.
The web simulator resolves a `run:<id>` against that repository's GitHub pipeline
before changing jobs. A failed-only retry preserves successful jobs and their logs.
One request advances each affected pipeline once. Invalid targets leave the simulation
unchanged (R4006). The workflow
form accepts plain string, number or boolean inputs (R2888–R2889).

Show saved or live explanations only for a failed attempt. When a forge reuses the run ID,
a changed attempt key starts a new explanation context even if the UI never saw the
retry in progress. Continue to reset on a different start time, commit or set of job
IDs, including when the key is absent. A duration change or job reordering alone
leaves the current explanation open (R4005).
Close the old explanation and ignore late command replies and stream updates (R4042).
Only the explanation belongs to an attempt. Keep the selected job, its log view and a refused
command's reason when the attempt key changes, since a provider update can move the key while
the pipeline runs. If a new attempt replaces the job ids, follow the selected job by name.
Without a job of that name, show the default job (R4092).

### 9.6 Review and merge controls

Display the reported counts and preserve unknown values. Load each file diff separately
and page through the review timeline. A draft note stays local to Koda until the user
selects it for publication. Publishing an inline comment immediately uses a separate
button. Resolve or reply only when a forge thread id is available. A request to an agent
names the selected project reviewer or CI agent. A reopened thread immediately shows its body,
replies and available actions even if the resolved thread was collapsed (R4046). A thread
resolved elsewhere stays open while its reply composer is open or holds text. Collapsing it
by hand keeps the draft (R4091).

A review that was not sent keeps its text, its verdict and its selected notes while the person
looks at another tab or page. The window holds it for each pull request, and a review that was
accepted clears it. A refused one keeps the text and the verdict, and the notes are chosen again,
for the forge may have some. A review on its way stays closed for a second submit when the tab is
shown again. The draft ends with the window or a reload of it (R5761).

A merge binds the displayed head. Bitbucket requires a separate acknowledgement of the
non-atomic check. The method selector remains available before acknowledgement. A change
of method or head clears that consent, including a switch back to an earlier method. A stale
head blocks resubmission (R4041).
After `forge.auto_merge_disabled`, disable the switch for this pull revision and show the
localized reason beside it. Other failures still allow another attempt (R4047).
The pre-merge delete option is explicit. A branch that stayed after the merge
can be deleted from the same box with `code.deleteMergedBranch`. It asks first, naming the branch, and
the Core compares the head before it deletes (R2890–R2892, R5603). Where the branch went with the
merge the action is not there.

### 9.7 Terminal rendering

Project tabs retain the selected checkout and show lower bounds for partial counts (R2896).
Attach only to a session of the selected worktree or to the requested sign-in terminal.
Each pane has its own xterm screen. A restart changes the stream generation. A new pane
starts with a snapshot, a reconnect resumes its cursor and a resync resets the parser.
Acknowledge a frame after the parser callback, including each output chunk in a batch.
Typing and resizing are disabled or suspended when the connection cannot accept commands.
Serialize input writes at UTF-8 boundaries and stop on refusal without replaying pasted
text. Keep terminal contents outside React and the query cache.

If the PTY channel refuses a write or a resize, return `terminal.exited`.
Keep the previous dimensions and never resend the command to a replacement
host (R3905).

Keep input disabled until the snapshot has been parsed and the attached pane has
enabled input. Output and a successful resize can both precede that transition.
Discard early keystrokes without replaying them when the pane becomes writable (R3313).

The [desktop input test](../../../e2e/electron/terminal-input.electron.ts) opens
a terminal in a reviewed project. It waits for the xterm input field to accept
edits, types through the keyboard and verifies a reply from the child process.
After a reload, a second reply must come from the original session. Requesting
closure leaves the process running until the user confirms (R3314).

Bind a stop confirmation to the selected terminal and its process generation.
If another window restarts it, dismiss the old dialog immediately and require
a fresh confirmation, including while the new generation is starting (R3903).
This holds for Close as well as for End process. A first shell and a starting
one carry no generation, so compare the state too (R4082).

A program chooses both the text and the destination of an OSC 8 link. A click
opens a review that shows the full destination, with Cancel and Open link.
Ignore a link outside the external-URL allow-list for `link` (L03 §5.12), and
never show the emulator's own confirmation (R4083).

Closing a live session asks before stopping the process. Leaving a tab only detaches the
viewer. Show remote grants in each pane. The Stop remote input control requires the
desktop command in L24 §3.4. The runtime dialog attaches to the Core's sign-in session
and does not submit prefilled installer commands (R2893–R2895).

## 10. Acceptance criteria

Each criterion carries where it runs (L28): `linux-ci`, `macos-ci`, `windows-ci` or `manual`.
Criteria not verifiable on Linux CI are marked so.

1. Every git test runs on a `sha1` and a `sha256` fixture repo; SHAs of 64 characters round-trip
   through `code.log`, `code.commit`, checkpoints and `forge_objects`. `linux-ci`
2. No git invocation uses a shell: the `Workspace` fake records argv arrays only, and every recorded
   call carries L08's hardened `-c` set. `linux-ci`
3. In an untrusted **and** in a trusted repo with `core.fsmonitor` set to a script that writes a
   marker file, `code.sourceControl`, `code.diff`, `code.log`, fetch and push do not create the
   marker (core#5); the same holds, table-driven, for every program key of L08 §5.12's git
   program-key list (the fixtures of L08 criterion 23, one case per key) through the panel commands: `core.askPass`
   with `code.fetch` and the background `git.autoFetch` against a fake forge answering 401 with no
   account; `gpg.ssh.program` and `gpg.program` with `code.commit` under an SSH and a GPG signing
   profile and with no signing profile (the commit is then unsigned); a `merge.x.driver` with a
   `.gitattributes` entry on a conflicting `code.stashPop` and `code.pull` (untrusted repo only; in a
   trusted repo the driver runs only inside the L09 §5.10 sandbox, as L08 criterion 42 says); `core.gitProxy` and a local
   `url.<base>.insteadOf` on `code.fetch` (`git.url_refused`). A repository-local `http.proxy`
   pointing at a fake proxy makes `code.push` in an untrusted repo reach the fake forge with no
   token, and the fake proxy never receives the token. After `trustProject`, the panel's commit runs
   hooks. `linux-ci`
4. `createWorktree` from an issue produces branch `koda/<n>-<slug>`, copies `.worktreeinclude`
   files, refuses entries that escape the root, and runs setup only after `approveScripts` with the
   current hash. `linux-ci`
5. `removeWorktree` on a dirty tree fails with `worktree.dirty` and the archive script does not run
   (fixture script writes a marker); with `force` it succeeds; the primary cannot be removed.
   `linux-ci`
6. Commit uses the resolved profile's name and email without modifying `.git/config`; with SSH
   signing configured the fixture verifies the signature (`git verify-commit`). `linux-ci`
7. Push over HTTPS to a fake forge receives the token through the credential helper; the token is
   absent from argv, child env, `.git/config` and logs (scan test). `linux-ci`; the Windows
   `.exe` helper path `windows-ci` (not verifiable on Linux CI).
8. A repeated `idempotencyKey` for `commit` returns the same SHA and creates one commit.
   `linux-ci`
9. `commitStage()` computed from Core state matches the UI's expected stage for each fixture state
   (stage, commit, push, create-pr, view-pr, clean). `linux-ci`
10. A worktree with an incompatible profile pick is refused (`git.profile_incompatible`); a
    `local` profile is accepted everywhere. `linux-ci`
11. Fake GitHub: list polling sends `If-None-Match`; a 304 keeps data; at `x-ratelimit-remaining: 0`
    no request is made before `x-ratelimit-reset`; a 429 with `retry-after: 30` waits ≥ 30 s.
    `linux-ci`
12. Merge with a stale `expectedHeadSha` fails with `forge.head_changed`; approving one's own PR
    fails with `forge.cannot_review_own`. `linux-ci`
13. `sendCommentsToAgent` appends exactly one user message to the worktree's session containing
    path, line and 3 lines of context per comment, flagged untrusted. `linux-ci`
14. `fixChecks` with failing checks sends log tails capped at 16 KiB each and 64 KiB total.
    `linux-ci`
15. `explainFailure` stores a summary that `getPipeline` returns as `failureSummary`, records usage
    with purpose `explain-failure`, and a second request for the same job returns the same id.
    Changing only the account or provider attempt invalidates the old explanation, including
    when the same failed jobs appear again with the same start time.
    `linux-ci`
16. A GitHub workflow run whose workflow file has `build`, `test (needs build)` and a matrix
    `deploy (needs test)` is shown as three stages with `stagesInferred: true`, the matrix jobs in
    the third; a run whose workflow file is missing, has a `needs` cycle or a 600 KiB file falls
    back to one stage "Jobs"; a YAML bomb (alias expansion) is refused without exceeding the
    parser limits; the run's jobs are returned before the file read completes. `linux-ci`
17. A renderer re-attaching with an old `seq` receives a snapshot whose rendered text equals the
    headless terminal's screen; a slow client pauses the PTY instead of losing output; a terminal
    writing above 5 MiB/s is paused in `pty-host` while Core RPC latency stays within its L27
    budget. `linux-ci`
18. Port detection reports a server started in a terminal within 4 s and removes it within 4 s of
    exit. `linux-ci` (Linux fixture); macOS `lsof` path `macos-ci`; Windows persistent PowerShell
    helper `windows-ci` (both not verifiable on Linux CI).
19. Two write-capable runs in one worktree: the second is held `worktree-busy` until the first ends.
    `linux-ci`
20. The same suite passes against the `Workspace` SSH fake (container SSH server, L24b) for status,
    commit, push and PTY; a tmux terminal becomes `lost` when the link drops, `running` again after
    reconnect with the same tmux session, and `closeTerminal` leaves no `koda-*` tmux session on the
    host. `linux-ci`
    Run `bash scripts/test-ssh-workspace.sh` on Linux with OpenSSH, bubblewrap and tmux.
    The isolated loopback peer must confirm the pushed head and the same shell process
    across a reconnect. The test adapter does not enable a desktop SSH connection
    or satisfy the M10 host enrollment checks (R3268).
21. Against a fake Bitbucket API: `createGitProfile` with provider `bitbucket` succeeds with a
    Bitbucket account; PR list, detail, inline comment, approve and merge map per §5.7; pipelines
    show steps as jobs; push uses `getForgeCredential` for `bitbucket.org` only. `linux-ci`
22. Injection vectors are refused before git runs (one case each, edge#12): `from.ref =
"--upload-pack=touch /tmp/x"` → `git.invalid_ref`; branch name `-x` → `git.invalid_ref`;
    `cloneUrl = "ext::sh -c touch% /tmp/x"` → `git.url_refused`; `file:///etc` →
    `git.url_refused`; a remote URL in `.git/config` set to `ext::…` → fetch refused; a submodule
    in a cloned fixture is not fetched. No marker file is created in any case. `linux-ci`
23. A remote whose push URL redirects the credential request to another host gets no token and the
    push fails with `git.credential_host_mismatch`; git's two-step username/password request on the
    right host succeeds. `linux-ci`
24. Fetch from an SSH remote whose key is not in the agent fails within 10 s with
    `git.ssh_auth_failed` (no hang); the child env contains `GIT_SSH_COMMAND` with
    `BatchMode=yes`. `linux-ci` The isolated workspace test uses a second SSH host
    alias for the same pinned peer with no client identity. Observe Git exit with a
    failed fetch inside the budget as well as a successful push with the test identity (R3268).
25. After trust, an edit to `.git/config` adding `core.hooksPath` (or `core.askPass`, or
    `http.proxy`) makes the next commit, push, `code.fetch` and background fetch fail with
    `code.git_config_changed` until `confirmGitConfig`; the trust dialog's key list equals the
    repository-local keys of the fixture that appear in L08 §5.12's list. `trustProject` with the
    vault locked fails `vault.locked` and leaves the repo `untrusted`. `linux-ci`
26. `createCheckpoint` on a fixture with a 20 MiB untracked file lists it in `skipped`; on a
    100 000-file repo it finishes within 2 s (`linux-ci` report-only timing per L27) or returns
    `code.checkpoint_timeout`; `restoreCheckpoint` with a path list restores only those paths and
    deletes no file absent from both trees. `linux-ci`
27. With the inotify limit exhausted (fixture lowers it), a worktree falls back to 5 s polling and
    still reports a change within 6 s. `linux-ci`
28. `code.stashList` returns a stash made by `code.stash`; `code.stashPop` restores it; a
    conflicting pop keeps the stash and returns `git.stash_conflict`. `linux-ci`
29. A `device:` principal gets `rpc.forbidden` (`reason: 'local_only'`) for `code.addProject`,
    `code.trustProject` and `code.openInEditor`, and `code.createTerminal`/`code.restartTerminal`/`code.writeTerminal` from
    a device create approvals answerable only at `local-desktop` (desktop-confirm only, L24 §3.4: a
    device answering gets `remote.desktop_confirm_only`, even the calling device with the biometric
    opt-in and a valid assertion). After the desktop allows a device's first
    `writeTerminal`, a second write from that device to that terminal within 8 h runs without an
    approval; after the terminal's Restart, the device's revocation or "Stop remote input", the next
    write parks again. `closeTerminal` from a device on a `running` terminal creates an approval
    and on an `exited` one succeeds at once. `linux-ci`
30. Forge polling of a repo creates `sync_jobs` row `forge:<rep_id>`, which turns `failing` on a 5xx
    and `idle` after the next 200, with one `sync_job.changed` per transition. `linux-ci`
31. A re-polled PR whose state did not change emits no second `pr.*` event; a re-run that turns a
    head from failing to passing emits a second `checks.completed`; a label change on an issue in the
    same state emits `issue.updated`; a second reviewer requested at the same head emits a second
    `pr.review_requested`; the same change seen by webhook and then by poll emits once, with the key
    of §3.6's table; `createPull` writes a
    `koda_pulls` row and its `pr.opened` carries `createdByKoda: true`. With a fake forge, every
    `pr.*` event carries `authorLogin`, `pr.review_requested` carries `reviewer`,
    `pr.review_submitted` carries `reviewId`, and `pr.updated` after a push carries the new
    `additions` and `deletions`. `linux-ci`
32. Junction creation for `link` entries and ConPTY terminals work on Windows. `windows-ci` (not
    verifiable on Linux CI)
33. `terminals.spawnForSignIn({ argv: ['codex', 'login'], env: { CODEX_HOME: d }, cwd })` with a
    fake CLI runs it without a login shell, its environment has `CODEX_HOME = d` and none of the
    Core's other variables beyond the L03 base, and the caller receives exit code 0. `linux-ci`
34. On an agentless SSH host with `agent_forwarding` off, `code.fetch` from an SSH remote fails
    within 10 s with `git.ssh_auth_failed` and the host guidance; with it on, the fetch succeeds
    through the forwarded agent while an agent shell command started on the same host sees no
    `SSH_AUTH_SOCK` (L24b §10 #8). `linux-ci` (M10)
35. A push on an agentless host answers the credential helper from
    `~/.koda/n/<ns>/run/<id>.cred.d/` only for the account's forge host, allows git's two-step
    request, and leaves no call dir after the push (L24b §10 #24). `linux-ci` (M10)
36. L25's `search` consumer indexes a repo and a pull request through `SearchSource.document` and
    receives `null` after the repo is removed. `linux-ci`

37. A GitHub webhook delivery for `pull_request.closed` (merged) ingested through
    `EventSource.ingest` emits `pr.merged` once; the next poll that sees the same change
    emits nothing; `registerHook` without hook permission fails with `forge.hook_permission`.
    `linux-ci`
38. `terminals.spawnForSignIn({ hostId, argv })` opens a `signin` terminal on the SSH fake host;
    with `prefill` the text is in the input line and nothing has run until Enter. `linux-ci`
39. Removing a worktree deletes `<run temp root>/cache/<wtr id>/`; a `session`-kind fork of a host
    mirror message creates the worktree on the fake host from the checkpoint ref. `linux-ci`
40. Bitbucket PR head with the fake forge (edge4#20): a PR from a fork is fetched from the source
    clone URL into the local branch and its `rev-parse` equals `source.commit.hash`; a fake whose
    source branch moves between the API read and the fetch leaves no branch and fails with
    `forge.pr_head_mismatch`; a `source.repository` clone link on another host, or one starting
    with `-`, fails with `git.url_refused` before git runs. `linux-ci`
41. On a fake Windows tier-2 host (`gitCredential: 'env'`), a push to the forge host receives the
    token through the inline helper, the token appears in no argv and no file on the host, and a
    request for another host gets no answer (R75). `linux-ci` (M10)
42. Fork PRs: with a fake forge, a PR from a fork whose head is named like an existing branch of the
    base repository (`release-2.x`) yields a worktree on `koda/pr-<n>` with
    `origin_pull_head = 'fork'`; `code.push` and `git_push` without a target from it fail with
    `git.pr_from_fork` and no ref changes on the fake remote; a same-repo PR whose head name exists
    locally also yields `koda/pr-<n>`. `linux-ci`
43. "Open file": an executable script (`chmod +x`), a `.command` file and a `.app` fixture are
    revealed (`os.showItemInFolder`) and the fake main receives no `os.openPath`; a `.md` file is
    opened; a worktree on the SSH fake returns `code.path_denied` with `reason: 'host'`. `linux-ci`
44. Git LFS: with a fake LFS endpoint and the user's global `filter.lfs.*`, a staged tracked file is
    committed as a pointer, `code.sourceControl` shows no spurious change, and on `code.push` the
    object reaches the fake endpoint before the ref update; without `git lfs` installed `code.push`
    fails `git.lfs_missing` and nothing is pushed. `linux-ci`
45. The credential helper compares `host:port`: a fake forge account on `git.example:8443` gets no
    token for a request to `git.example` (443) and vice versa. `code.updatePull { state: 'closed' }`
    closes the PR on the fake forge and emits `pr.closed`. `linux-ci`
46. A folder without Git is added, trusted and worked in: files, a terminal and a session work, and each
    procedure that needs Git answers `git.not_a_repository`. After `git init` in that folder the same
    project id is a repository with its trust and its conversations; without `.git` it is a folder
    again. A hook or a remote in the new repository asks for a review. `linux-ci`
47. The home folder, a system folder and a path in a `.git` are refused with `folder.forbidden`. A folder
    inside a repository, or with repositories in it, is added and names them, and `code.startGit`
    refuses it. `linux-ci`
48. Two sessions that write in the same folder without Git, or in a folder and a project inside it, do
    not run at the same time. `linux-ci`

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied: L05 §11 item 5 (`terminals.spawnForSignIn` takes `hostId?` and `prefill?`, §3.2), L09 §11
item 8 (run cache deleted with the worktree, §5.4), L25 (`SearchSource.document`, §3.2), L18 §11
(R69 `EventSource.ingest` and hooks, §3.2, §5.12), L16 §11 (Bitbucket forge, §5.7), L24b §5.24
(host worktree for forks, §5.4). This document's request to L08 (git refs and URLs validated with
§5.1's rules) is satisfied in L08 §5.10; L08 §5.12 owns the git program-key list, LFS and merge
drivers (round 8). Round 8 requests, satisfied by their owners (closing pass): L24 §3.4 owns the `writeTerminal` remote-input grant and drops
"PR close" only if `code.updatePull { state }` is not kept (it is, §3.4); L18 §5.7.3's forge row
reads "forge events (GitHub, GitLab, Bitbucket) | L20 §3.6's dedup table"; L17 §2.2 links §3.6's
table; L08 §5.10 `git_push` refuses a fork worktree without an explicit target (`git.pr_from_fork`);
L01 §3.6 `os.showItemInFolder` is used by `code.openInEditor`.

### Contracts (coordinator, at the owning milestone)

- `package.json` dependencies `octokit`, `@gitbeaker/rest`, `node-pty`, `@xterm/headless`,
  `@xterm/addon-serialize`, `@xterm/xterm`, and a YAML parser for workflow files (safe mode).
- Domain types (R18, M6): `Repo` adds `reviewerAgentId?`, `ciAgentId?`, `trust`; `DiffFile.binary?`,
  `DiffFile.truncated?`; `TerminalView` replaces `TerminalSession` (with `lost`/`reattaching`, and `remoteInput?`, round 8);
  `PullRequest.files` and `SourceControlState.diffs` removed (§9).
- (R64, R65, R69): `GitProvider 'bitbucket'` visible again; `Pipeline.stagesInferred?`; error codes
  `forge.hook_permission`, `forge.auto_merge_unavailable`; `SpawnForSignIn` input `hostId?`,
  `prefill?`.
- (Round 8) error code `git.pr_from_fork`; `worktrees.origin_pull_head`; `code.openInEditor`
  output `revealed`; `code.updatePull` input `state`; `repos.forge` value `bitbucket`.
- (Round 6, edge4#20, R75) error code `forge.pr_head_mismatch`; the Bitbucket PR-head fetch of §5.1
  and the tier-2 Windows inline credential helper of §5.6.
