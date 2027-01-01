import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KodaClient } from '@koda/contracts/rpc';
import { connectFakeModel } from '../../test/contract/seed';
import { agentForm } from '../pwa/model';

/**
 * What the core flows add to the workspace `W-small` of L27 through public procedures: a model that
 * answers, an agent that uses it, and a project. The rows of `W-small` have none of the three.
 */
export interface FlowSeed {
  /** An agent that asks before it changes something, and its direct conversation. */
  agent: { id: string; name: string };
  conversationId: string;
  /** A Git project with one commit, whose `note.txt` changed since. */
  repo: { id: string; name: string; path: string; worktreeId: string };
}

const PASSPHRASE = 'correct horse battery staple';

/** The repository that the picker of a test build gives (L28 §5.4). */
function changedRepo(home: string): string {
  const path = join(home, 'contract-repo');
  mkdirSync(path);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', ...args], {
      cwd: path,
      env: { PATH: process.env['PATH'] ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
    });
  git('init', '--quiet', '-b', 'main');
  writeFileSync(join(path, 'note.txt'), 'the first line\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'First');
  writeFileSync(join(path, 'note.txt'), 'the first line\nthe second line\n');
  return path;
}

export async function seedFlows(
  client: KodaClient,
  at: { home: string; provider: string },
): Promise<FlowSeed> {
  await client.vault.setup({ method: 'passphrase', passphrase: PASSPHRASE });
  const model = await connectFakeModel(client, at.provider);
  const { value: agent } = await client.agents.create({ form: agentForm(model) });
  const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });

  const path = changedRepo(at.home);
  await client.code.createGitProfile({
    ...{ provider: 'local', label: 'Ada', signing: { kind: 'none' } },
    ...{ authorName: 'Ada', authorEmail: 'ada@example.invalid' },
  });
  const [grant] = (await client.app.pickGrants({ kind: 'directory' })).value.grants;
  if (!grant) throw new Error('no folder was picked');
  const { value: repo } = await client.code.addProject({ path: grant });
  const { preview } = await client.code.getRepo({ repoId: repo.id, preview: true });
  if (preview) await client.code.trustProject({ repoId: repo.id, reviewHash: preview.reviewHash });
  const worktreeId = repo.worktrees.find((tree) => tree.primary)?.id;
  if (!worktreeId) throw new Error('the project has no folder');
  return {
    agent: { id: agent.id, name: agent.name },
    conversationId: dm.id,
    repo: { id: repo.id, name: repo.name, path, worktreeId },
  };
}
