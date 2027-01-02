import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { cp, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { call, done, programOf } from './m10-host-agent-fixture';
import { POLL, turn } from './m4-fixture';
import { realGit, withHostProject } from './m10-projects-fixture';

/** What people and agents do in a checkout on an SSH host, beside Git by hand (L20 §5.4, §5.6). */

const hostProject = withHostProject(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')(
  'work in a project on an SSH host',
  { timeout: 60_000 },
  () => {
    it('L20 §5.1: a trust shows the same files there as for the same folder here', async () => {
      const { root, code, add, t } = await hostProject();
      for (const folder of ['.agents/skills/a', '.claude/skills/b', '.koda'])
        mkdirSync(join(root, folder), { recursive: true });
      writeFileSync(join(root, 'AGENTS.md'), 'agents');
      writeFileSync(join(root, 'CLAUDE.md'), 'claude');
      writeFileSync(join(root, '.mcp.json'), '{}');
      writeFileSync(join(root, '.agents/skills/a/SKILL.md'), 'a');
      symlinkSync('../../../AGENTS.md', join(root, '.claude/skills/b/SKILL.md'));
      writeFileSync(join(root, '.koda/worktree.json'), '{}');
      writeFileSync(join(root, 'README.md'), 'not one of them');
      const here = join(t.home, 'same');
      await cp(root, here, { recursive: true, verbatimSymlinks: true });
      const preview = async (repoId: `rep_${string}`) =>
        (await code.getRepo({ repoId, preview: true })).preview?.entries.map(
          ({ kind, name }) => `${kind} ${name}`,
        );
      const there = await preview((await add()).id);
      const grant = await t.grant(here, 'directory');
      const local = await preview((await code.addProject({ path: grant })).value.id);
      expect(local).toContain('file AGENTS.md');
      expect(there).toEqual(local);
    });

    it('L20 AC 4 on a host: only a reviewed setup script runs, in the checkout there', async () => {
      const { root, code, ready, t } = await hostProject();
      mkdirSync(join(root, '.koda'));
      const setup = (command: string) =>
        writeFileSync(join(root, '.koda/worktree.json'), JSON.stringify({ setup: [command] }));
      setup('pwd > made.txt');
      const { repoId, worktreeId } = await ready();
      const run = () => code.runWorktreeScript({ worktreeId, kind: 'setup' });
      await expect(run()).rejects.toMatchObject({ code: 'code.script_not_approved' });
      const { preview } = await code.getRepo({ repoId, preview: true });
      await code.approveScripts({ repoId, setupHash: preview?.setup?.hash ?? '' });
      let over = false;
      const running = run().finally(() => (over = true));
      await expect.poll(() => (t.clock.advance(100), over), POLL).toBe(true);
      const { value } = await running;
      expect(readFileSync(join(root, 'made.txt'), 'utf8')).toBe(`${root}\n`);
      expect(await code.listTerminals({ worktreeId })).toContainEqual(
        expect.objectContaining({ id: value.terminalId, kind: 'setup', exitCode: 0 }),
      );
      setup('touch other.txt');
      await expect(run()).rejects.toMatchObject({ code: 'code.script_not_approved' });
      expect(existsSync(join(root, 'other.txt'))).toBe(false);
    });

    it('L24b AC 23: code.cloneOnHost clones there with the options of Koda', async () => {
      const { root, code, id, home, git } = await hostProject({
        outside: () => ({ network: { resolver: () => Promise.resolve(['93.184.216.34']) } }),
      });
      const bare = join(home, 'forge.git');
      await git(home, 'clone', '--quiet', '--bare', root, bare);
      const log = join(home, 'clone.log');
      // The server of the forge is a folder of the host.
      programOf(
        home,
        'git',
        `case " $* " in *' clone '*) printf '%s\\n' "$*" >> '${log}'
GIT_ALLOW_PROTOCOL=file exec '${realGit}' -c 'url.${bare}.insteadOf=https://forge.example/a/b.git' "$@";; esac
exec '${realGit}' "$@"`,
      );
      const { value } = await code.cloneOnHost({
        hostId: id,
        url: 'https://forge.example/a/b.git',
      });
      expect(value).toMatchObject({ hostId: id, trust: 'untrusted', name: 'b' });
      expect(readFileSync(join(home, 'koda/b/one.txt'), 'utf8')).toBe('one\ntwo\n');
      expect(readFileSync(log, 'utf8')).toMatch(/core\.hooksPath=.* clone .*--end-of-options/);
    });

    it('L20 §5.6, L06 §5.13: an agent commits there, and a rewind restores the checkout', async () => {
      const { root, code, ready, t, agent, becomes, send, git, id } = await hostProject();
      const { worktreeId } = await ready();
      const { value } = await t.client.conversations.create({
        kind: 'session',
        agentIds: [agent.id],
        worktreeId,
      });
      const conversationId = value.id;
      await t.client.conversations.update({ id: conversationId, permissionMode: 'full-access' });
      await t.load([
        turn([call('write_file', { path: 'two.txt', content: 'two' })]),
        turn([call('git_status', {})]),
        turn([call('git_commit', { message: 'by the agent', paths: ['two.txt'] })]),
        done,
      ]);
      const first = await send(conversationId, 'Commit it');
      await becomes(first.runId, { status: 'completed' });
      const calls = t.db
        .prepare('select tool_name, status, error_code from tool_calls where run_id = ?')
        .all(first.runId);
      expect(calls).toMatchObject([{ status: 'done' }, { status: 'done' }, { status: 'done' }]);
      expect(await git(root, 'log', '-1', '--format=%s')).toBe('by the agent');
      expect(t.db.prepare('select host_id from runs where id = ?').pluck().get(first.runId)).toBe(
        id,
      );

      await t.load([
        turn([call('read_file', { path: 'one.txt' })]),
        turn([call('write_file', { path: 'one.txt', content: 'changed' })]),
        turn([call('write_file', { path: 'three.txt', content: 'three' })]),
        done,
      ]);
      const { runId, messageId } = await send(conversationId, 'Change more');
      await becomes(runId, { status: 'completed' });
      expect(readFileSync(join(root, 'one.txt'), 'utf8')).toBe('changed');
      await t.client.sessions.rewind({ conversationId, toMessageId: messageId, files: 'restore' });
      expect(readFileSync(join(root, 'one.txt'), 'utf8')).toBe('one\ntwo\n');
      expect(existsSync(join(root, 'three.txt'))).toBe(false);
      expect((await code.sourceControl({ worktreeId })).changes).toEqual([]);
    });

    it('L20 §5.4: a change on the host reaches the screen without a question', async () => {
      const { root, code, ready, t } = await hostProject();
      const { worktreeId } = await ready();
      expect((await code.sourceControl({ worktreeId })).changes).toEqual([]);
      writeFileSync(join(root, 'late.txt'), 'late');
      await rename(join(root, 'late.txt'), join(root, 'later.txt'));
      await expect
        .poll(async () => {
          t.clock.advance(1_000);
          return (await code.sourceControl({ worktreeId })).changes.map(({ path }) => path);
        }, POLL)
        .toEqual(['later.txt']);
    });

    it('L24b §5.5: a host that cannot tell of changes is looked at every 5 s unless somebody chose', async () => {
      const { root, code, ready, t } = await hostProject();
      const { worktreeId } = await ready();
      expect((await code.sourceControl({ worktreeId })).polling).toBe(true);
      const added = () =>
        t.core.db.conn.prepare('select added from worktrees where id = ?').pluck().get(worktreeId);
      expect(added()).toBe(0);
      writeFileSync(join(root, 'one.txt'), 'one\ntwo\nthree\n');
      let waited = 0;
      await expect
        .poll(() => {
          t.clock.advance(1_000);
          waited += 1;
          return added();
        }, POLL)
        .toBe(1);
      expect(waited).toBeGreaterThanOrEqual(5);
    });
  },
);
