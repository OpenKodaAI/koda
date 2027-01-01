import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureGit } from '../../../../test/fixtures/git';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createInProcessClient } from '../testing';
import { tokenAccount } from './m5-grants-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';
import { onHost, vendors } from './m10-mirror-mcp-fixture';

/** The runs of a session in a project of a host that has a Core (L24b §5.15, L20 §5.6). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(startFakeProviderServer);
const ADA = ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid'];
const call = (name: string, args: object) => ({
  stream: [{ toolCall: { name, args } }],
  usage: { input: 9, output: 3 },
});

async function project(more: { untrusted?: boolean; remote?: string } = {}) {
  const h = await pair({ writes: true });
  const root = join(h.p.home, 'work', 'app');
  mkdirSync(root, { recursive: true });
  const inRoot = await fixtureGit(root);
  const git = async (at: string, ...args: string[]) =>
    (await inRoot('-C', at, ...ADA, ...args)).trim();
  await git(root, 'init', '--quiet', '-b', 'main');
  writeFileSync(join(root, 'one.txt'), 'one\n');
  await git(root, 'add', '-A');
  await git(root, 'commit', '--quiet', '-m', 'first');
  if (more.remote) await git(root, 'remote', 'add', 'origin', more.remote);
  const { code, conversations } = h.t.client;
  const added = (await code.addProject({ hostId: h.p.id, path: root })).value;
  const repoId = added.id;
  const trust = async () => {
    const { preview } = await code.getRepo({ repoId, preview: true });
    return (await code.trustProject({ repoId, reviewHash: preview!.reviewHash })).value;
  };
  if (!more.untrusted) await trust();
  const worktreeId = added.worktrees.find(({ primary }) => primary)!.id;
  const talk = async (tree = worktreeId) => {
    const { value } = await conversations.create({
      ...{ kind: 'session', title: 'In the project', agentIds: [h.agentId], worktreeId: tree },
    });
    await conversations.update({ id: value.id, permissionMode: 'full-access' });
    return value.id;
  };
  const toolsOf = (runId: string) =>
    h.host
      .prepare(
        'select tool_name, status, error_code from tool_calls where run_id = ? order by rowid',
      )
      .all(runId);
  return { ...h, h, root, git, code, repoId, worktreeId, trust, talk, toolsOf };
}

describe.skipIf(process.platform === 'win32')('a project of a host with a Core', TIME, () => {
  it('L24b §5.15: a run works in the checkout that the person trusts, with the chosen author', async () => {
    const { h, root, git, code, repoId, worktreeId, talk, toolsOf } = await project();
    const profile = await code.createGitProfile({
      ...{ label: 'Work', provider: 'local', authorName: 'Ines', authorEmail: 'ines@example.org' },
      signing: { kind: 'none' },
    });
    await code.updateProject({ repoId, gitProfileId: profile.value.id });
    const conversationId = await talk();
    await h.load([
      call('write_file', { path: 'two.txt', content: 'two' }),
      call('git_commit', { message: 'by the agent', paths: ['two.txt'] }),
      call('write_file', { path: 'three.txt', content: 'three' }),
      said('Done'),
    ]);
    const { runId } = await h.send(conversationId, 'Commit it');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(toolsOf(runId)).toMatchObject([
      { tool_name: 'write_file', status: 'done' },
      { tool_name: 'git_commit', status: 'done' },
      { tool_name: 'write_file', status: 'done' },
    ]);
    expect(await git(root, 'log', '-1', '--format=%s|%an|%ae')).toBe(
      'by the agent|Ines|ines@example.org',
    );
    // The desktop looks at the same files.
    const { changes } = await code.sourceControl({ worktreeId });
    expect(changes.map(({ path }) => path)).toEqual(['three.txt']);
  });

  it('L24b §5.15: nothing runs in a project that nobody trusts, or whose Git changed since', async () => {
    const { h, git, root, code, repoId, talk, trust } = await project({ untrusted: true });
    await expect(talk()).rejects.toMatchObject({ code: 'code.untrusted' });

    await trust();
    await h.load([said('Fine')]);
    const conversationId = await talk();
    await h.ask(conversationId, 'Look');
    await git(root, 'config', 'core.fsmonitor', './watch.sh');
    const changed = await h.send(conversationId, 'Look again');
    await h
      .until(() => h.run(changed.runId))
      .toMatchObject({
        ...{ status: 'failed', error_code: 'code.git_config_changed' },
      });
    // The person looks at it and says yes, and the host hears of it with the next run.
    const { preview } = await code.getRepo({ repoId, preview: true });
    await code.confirmGitConfig({ repoId, gitConfigHash: preview!.gitConfigHash });
    await h.load([said('Again')]);
    await h.ask(conversationId, 'And now?');
  });

  it('L20 §5.6, L24b §5.10: Git on the host gets the account of the project, and no tool does', async () => {
    const token = makeCanary();
    vendors(() =>
      Response.json(
        { id: 7, login: 'octo', name: 'Octo' },
        { headers: { 'x-oauth-scopes': 'repo' } },
      ),
    );
    const { h, git, root, code, repoId, talk } = await project({
      remote: 'https://github.com/koda/app.git',
    });
    const { integrations } = h.t.client;
    const id = 'github';
    const accountId = await tokenAccount(h.t, id, token);
    await integrations.setAccountAgents({ id, accountId, agentIds: [] });
    await h.load([said('One'), said('Two')]);
    const conversationId = await talk();
    const given = async (text: string) => {
      const { runId } = await h.send(conversationId, text);
      await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
      return onHost(h).bundle(runId);
    };
    // Without "Allow on hosts" the host pushes with nothing of this account.
    expect((await given('Look')).tools.accounts).toEqual([]);

    const { value } = await integrations.setAllowOnHosts({ id, accountId, allow: true });
    if (!('challenge' in value)) throw new Error('no question');
    const { challenge } = value;
    await integrations.setAllowOnHosts({ id, accountId, allow: true, challenge });
    const { tools, credentialRefs } = await given('Look again');
    expect(tools.accounts).toMatchObject([{ accountId, via: 'home', forgeHost: 'github.com' }]);
    expect(credentialRefs.map(({ kind }) => kind).sort()).toEqual(['git', 'provider']);
    expect(tools.names.filter((name) => name.startsWith('github__'))).toEqual([]);
    // The project of the host finds it, and it belongs to no agent there.
    const there = h.host.prepare('select id, is_default as usual from integration_accounts').all();
    expect(there).toEqual([{ id: accountId, usual: 1 }]);
    expect(h.host.prepare('select * from integration_account_agents').all()).toEqual([]);
    const here = h.host.prepare('select id from repos').pluck().get() as `rep_${string}`;
    const seen = await createInProcessClient(h.p.host.core).code.getRepo({ repoId: here });
    expect(seen.forgeStatus?.account).toMatchObject({ id: accountId });
    expect(await git(root, 'config', '--list')).not.toContain(token);
    expect((await code.getRepo({ repoId })).id).toBe(repoId);
    assertCanaryFreeSync({ markers: [token], roots: [h.p.home] });
  });

  it('L20 AC 39: a fork of a mirrored message has the files that the host had then', async () => {
    const { h, root, git, code, repoId, talk } = await project();
    const conversationId = await talk();
    await h.load([
      ...[call('write_file', { path: 'note.txt', content: 'then' }), said('First')],
      ...[call('write_file', { path: 'note.txt', content: 'later' }), said('Second')],
    ]);
    await h.ask(conversationId, 'Write it');
    const [answer] = (await h.said(conversationId)).filter(({ author }) => author === 'agent');
    const fork = () =>
      h.t.client.conversations.fork({ fromMessageId: answer!.id as `msg_${string}` });
    // The host may still be putting the files of the run aside.
    const at = (await fork()).value;
    await h.ask(conversationId, 'Write it again');
    const { value } = await fork();
    expect(value.id).not.toBe(at.id);
    const tree = h.t.db
      .prepare(
        `select w.id, w.path, w.origin_kind as origin, r.host_id as host from conversations c
          join worktrees w on w.id = c.worktree_id join repos r on r.id = w.repo_id where c.id = ?`,
      )
      .get(value.id) as { id: string; path: string; origin: string; host: string };
    expect(tree).toMatchObject({ origin: 'checkpoint', host: h.p.id });
    expect(tree.path.startsWith(h.p.home)).toBe(true);
    expect(readFileSync(join(tree.path, 'note.txt'), 'utf8')).toBe('then');
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('later');
    expect(await git(root, 'worktree', 'list')).toContain(tree.path);
    expect((await code.getRepo({ repoId })).worktrees).toHaveLength(3);

    // The host has never seen this checkout. It works there from the first message on.
    await h.load([call('read_file', { path: 'note.txt' }), said('It says then')]);
    await h.ask(value.id, 'What does it say?');

    await h.away();
    await expect(fork()).rejects.toMatchObject({ code: 'host.offline' });
  });
});
