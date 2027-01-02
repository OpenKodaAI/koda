import { defineAccessFor, defineTopics, type ProcedureMeta } from './procedure-meta';
import { entityTopic } from './topics';
import type { codeContract } from './rpc/code';
import type { runtimesContract } from './rpc/runtimes';

const version = { since: '0.7', sensitive: false } as const;
const query = { ...version, kind: 'query', access: 'remote-allowed', scope: 'read' } as const;
const local = { ...version, kind: 'command', access: 'local-only' } as const;
const manage = { ...version, kind: 'command', access: 'remote-allowed', scope: 'manage' } as const;
const approval = { ...manage, access: 'remote-with-approval' } as const;
const chat = { ...manage, scope: 'chat' } as const;
const desktop = { ...approval, desktopApprovalOnly: true, sensitive: true } as const;
const stream = { ...query, kind: 'stream', sensitive: true } as const;
const repository = defineTopics<{ repoId?: string }>(({ repoId }) =>
  repoId ? [entityTopic('repo', repoId), 'integrations', 'git-profiles'] : ['repos'],
);
const repo = { ...query, topics: repository };
const forgeQuery = (collection: 'pulls' | 'issues' | 'pipelines') => ({
  ...query,
  topics: (input: unknown) => [...repository(input), collection],
});
const pulls = forgeQuery('pulls');
const issues = forgeQuery('issues');
const pipelines = forgeQuery('pipelines');
const tree = {
  ...query,
  topics: defineTopics<{ worktreeId?: string }>(({ worktreeId }) =>
    worktreeId ? [entityTopic('worktree', worktreeId)] : ['worktrees'],
  ),
};
const providers = { ...query, topics: () => ['providers', 'settings', 'guardrails'] };
const network = { ...approval, timeoutMs: 125000 };
const reviewPreview = defineAccessFor<{ preview?: boolean }>(({ preview }) =>
  preview ? 'local-only' : 'remote-allowed',
);
const update = defineAccessFor<{ remoteName?: string }>((input) =>
  Object.hasOwn(input, 'remoteName') ? 'local-only' : 'remote-with-approval',
);
const close = defineAccessFor<{ id: string }, { id: string; state: string } | undefined>(
  ({ id }, stored) =>
    stored?.id === id && stored.state === 'exited' ? 'remote-allowed' : 'remote-with-approval',
);
type Paths = `code.${keyof typeof codeContract}` | `runtimes.${keyof typeof runtimesContract}`;
export const codeMeta = {
  'code.listHosts': { ...query, topics: () => ['hosts'] },
  'code.listRepos': {
    ...query,
    topics: () => ['repos', 'worktrees', 'git-profiles', 'integrations'],
  },
  'code.getRepo': { ...repo, sensitive: true, accessFor: reviewPreview },
  'code.sourceControl': tree,
  'code.diff': tree,
  'code.log': tree,
  'code.stashList': tree,
  'code.listNotes': { ...query, topics: () => ['repos', 'worktrees'] },
  'code.listPulls': pulls,
  'code.getPull': pulls,
  'code.pullFiles': pulls,
  'code.pullDiff': pulls,
  'code.pullTimeline': pulls,
  'code.listIssues': issues,
  'code.getIssue': issues,
  'code.listPipelines': pipelines,
  'code.getPipeline': pipelines,
  'code.listTerminals': { ...query, topics: () => ['terminals'] },
  'code.listGitProfiles': { ...query, topics: () => ['git-profiles', 'repos', 'integrations'] },
  'code.forgeStatus': repo,
  'code.addProject': { ...local, sensitive: true, timeoutMs: 1810000, heavy: true },
  'code.startGit': { ...local, since: '0.12' },
  'code.trustProject': local,
  'code.confirmGitConfig': local,
  'code.removeProject': local,
  'code.updateProject': { ...approval, accessFor: update },
  'code.createWorktree': approval,
  'code.removeWorktree': { ...approval, timeoutMs: 370000 },
  'code.approveScripts': local,
  'code.runWorktreeScript': approval,
  'code.fetch': { ...manage, timeoutMs: 125000 },
  'code.stage': manage,
  'code.unstage': manage,
  'code.discard': approval,
  'code.commit': { ...network, timeoutMs: 250000 },
  'code.stash': approval,
  'code.stashPop': approval,
  'code.push': network,
  'code.openInEditor': local,
  'code.addNote': manage,
  'code.deleteNote': manage,
  'code.sendNotes': chat,
  'code.createGitProfile': { ...local, sensitive: true },
  'code.updateGitProfile': { ...local, sensitive: true },
  'code.setDefaultGitProfile': local,
  'code.removeGitProfile': { ...local, sensitive: true },
  'code.restoreGitProfiles': { ...local, sensitive: true },
  'code.createPull': approval,
  'code.updatePull': approval,
  'code.submitReview': approval,
  'code.addReviewComment': approval,
  'code.replyThread': approval,
  'code.resolveThread': approval,
  'code.sendCommentsToAgent': chat,
  'code.requestReview': approval,
  'code.merge': network,
  'code.deleteMergedBranch': { ...local, timeoutMs: 125000 },
  'code.setAutoMerge': approval,
  'code.rerunChecks': approval,
  'code.cancelPipeline': approval,
  'code.dispatchWorkflow': { ...approval, sensitive: true },
  'code.fixChecks': approval,
  'code.explainFailure': chat,
  'code.assignIssue': approval,
  'code.refreshForge': manage,
  'code.createTerminal': desktop,
  'code.restartTerminal': desktop,
  'code.writeTerminal': desktop,
  'code.resizeTerminal': manage,
  'code.renameTerminal': manage,
  'code.killTerminal': approval,
  'code.closeTerminal': { ...manage, accessFor: close },
  'code.attachTerminal': { ...stream, scope: 'observe' },
  'code.jobLog': stream,
  'code.explanation': stream,
  'runtimes.list': providers,
  'runtimes.capabilities': {
    ...providers,
    topics: () => [...providers.topics(), 'agents', 'conversations'],
  },
  'runtimes.detect': local,
  'runtimes.setPath': { ...local, sensitive: true },
  'runtimes.setFlag': local,
  'runtimes.addLogin': local,
  'runtimes.signIn': { ...local, sensitive: true },
  'runtimes.openInstaller': local,
  'runtimes.probe': manage,
  'runtimes.acknowledgeFullAccess': local,
  'runtimes.revokeFullAccess': manage,
  'runtimes.addAcpAgent': { ...local, sensitive: true },
  'runtimes.trustAcpAgent': { ...local, sensitive: true },
} as const satisfies Record<Paths, ProcedureMeta>;
