import type { ReviewCommentView } from '@koda/contracts/entities/forge';
import { resolveRepoProfile } from '@koda/contracts/lib/git-profiles';
import { pullRequests, issues, pipelines } from '../../../mocks/code';
import { fixtureId } from '../kernel';
import { issueKey, prKey } from '../code/shared';
import type { MockCode } from '../code/state';

function author<K extends string>({
  name,
  kind,
  agentId,
}: {
  name: string;
  kind: K;
  agentId?: string;
}) {
  return { name, kind, ...(agentId ? { agentId: fixtureId('agt', agentId) } : {}) };
}
type Comment = (typeof pullRequests)[number]['comments'][number];
function comment({ replies, author: writer, ...row }: Comment): ReviewCommentView {
  return {
    ...row,
    author: author(writer),
    ...(row.path ? { side: 'new', threadId: row.id } : {}),
    ...(replies ? { replies: replies.map(comment) } : {}),
  };
}
function seedPipelines(state: MockCode) {
  for (const { failureSummary, ...item } of structuredClone(pipelines)) {
    const repoId = fixtureId('rep', item.repoId);
    const { gitProfileId, host } = state.repo(repoId);
    const { profile } = resolveRepoProfile(state.profiles, gitProfileId, host);
    const summaries = new Map<string, string>();
    if (profile?.accountId && failureSummary) summaries.set(profile.accountId, failureSummary);
    state.pipelines.set(item.id, {
      ...item,
      repoId,
      commitSha: item.commitSha.padEnd(40, '0'),
      attempt: 1,
      summaries,
    });
  }
}
export function seedForge(state: MockCode) {
  seedPipelines(state);
  for (const { files, comments, author: writer, ...row } of structuredClone(pullRequests)) {
    const repoId = fixtureId('rep', row.repoId);
    const key = prKey(repoId, row.number);
    const pipeline = [...state.pipelines.values()].find(
      (p) => p.repoId === repoId && p.branch === row.sourceBranch,
    );
    const tree = state.repo(repoId).worktrees.find((t) => t.pullRequestNumber === row.number);
    const headSha =
      pipeline?.commitSha ??
      (tree ? state.panel(tree.id).commits[0]?.sha : undefined) ??
      row.number.toString(16).padStart(40, '0');
    const timeline = comments.map(comment);
    state.pulls.set(key, {
      ...row,
      repoId,
      headSha,
      author: author(writer),
      checks: row.checks.map((c) => ({ ...c, id: row.number + '-' + c.id })),
      comments: timeline.slice(0, 50),
      commentCount: timeline.length,
    });
    state.timeline.set(key, timeline);
    state.pullAccounts.set(
      key,
      fixtureId('acc', row.repoId === 'acme-web' ? 'gh-acme' : 'gl-northwind'),
    );
    state.files.set(key, files);
  }
  for (const row of structuredClone(issues)) {
    const { assigneeAgentId, ...issue } = row;
    const repoId = fixtureId('rep', row.repoId);
    const r = state.repo(repoId);
    const home = r.host === 'gitlab' ? 'https://gitlab.com/' : 'https://github.com/';
    const path = r.host === 'gitlab' ? '/-/issues/' : '/issues/';
    const url = home + r.owner + '/' + r.name + path + row.number;
    state.issues.set(issueKey(repoId, row.number), {
      ...issue,
      repoId,
      commentCount: issue.comments.length,
      ...(row.source === r.host ? { url } : {}),
      ...(assigneeAgentId ? { assigneeAgentId: fixtureId('agt', assigneeAgentId) } : {}),
    });
  }
}
