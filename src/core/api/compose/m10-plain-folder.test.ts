import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { call, done } from './m10-host-agent-fixture';
import { turn } from './m4-fixture';
import { withHostProject } from './m10-projects-fixture';

/** A folder without Git on an SSH host is a project too (L20 §5.1, ADR 0212). */

const hostProject = withHostProject(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')(
  'a folder without Git on an SSH host',
  { timeout: 30_000 },
  () => {
    it('ADR 0212: an agent works in it, and what its tools changed can be undone', async () => {
      const { code, home, ready, t, agent, becomes, send, id } = await hostProject();
      const root = join(home, 'notes');
      mkdirSync(root);
      writeFileSync(join(root, 'a.md'), 'base\n');
      const { repo, repoId, worktreeId } = await ready(root);
      expect(repo).toMatchObject({ hostId: id, name: 'notes', git: false, trust: 'trusted' });
      expect((await code.getRepo({ repoId })).folder).toEqual({ contains: [], canStartGit: true });
      await expect(code.sourceControl({ worktreeId })).rejects.toMatchObject({
        code: 'git.not_a_repository',
      });

      const { value } = await t.client.conversations.create({
        ...{ kind: 'session', agentIds: [agent.id], worktreeId },
      });
      const conversationId = value.id;
      await t.load([
        turn([call('read_file', { path: 'a.md' })]),
        turn([call('write_file', { path: 'a.md', content: 'changed\n' })]),
        turn([call('write_file', { path: 'b.md', content: 'made\n' })]),
        done,
      ]);
      const { runId, messageId } = await send(conversationId, 'Write');
      await becomes(runId, { status: 'completed' });
      expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('changed\n');
      await t.client.sessions.rewind({ conversationId, toMessageId: messageId, files: 'restore' });
      expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('base\n');
      expect(existsSync(join(root, 'b.md'))).toBe(false);
    });

    it('ADR 0212: it becomes a repository there, by hand or by Koda', async () => {
      const { code, home, ready, git, add } = await hostProject();
      const byHand = join(home, 'by-hand');
      mkdirSync(byHand);
      writeFileSync(join(byHand, 'a.md'), 'base\n');
      const first = await ready(byHand);
      await git(byHand, 'init', '--quiet', '-b', 'trunk');
      const page = await code.getRepo({ repoId: first.repoId });
      expect(page).toMatchObject({ id: first.repoId, defaultBranch: 'trunk', trust: 'trusted' });
      expect(page.git).toBeUndefined();
      const state = await code.sourceControl({ worktreeId: first.worktreeId });
      expect(state.changes).toMatchObject([{ path: 'a.md', status: 'untracked' }]);

      const byKoda = join(home, 'by-koda');
      mkdirSync(byKoda);
      const second = await ready(byKoda);
      const { value } = await code.startGit({ repoId: second.repoId });
      expect(value).toMatchObject({ id: second.repoId, trust: 'trusted' });
      expect(value.git).toBeUndefined();
      expect((await code.sourceControl({ worktreeId: second.worktreeId })).changes).toEqual([]);

      // The folder of this rig has the repository `app` in it. The home folder is nobody's project.
      const around = await add('~/work');
      expect((await code.getRepo({ repoId: around.id })).folder).toEqual({
        ...{ contains: ['app'], canStartGit: false },
      });
      await expect(add('~')).rejects.toMatchObject({ code: 'folder.forbidden' });
    });
  },
);
