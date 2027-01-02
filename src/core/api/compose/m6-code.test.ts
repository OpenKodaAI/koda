import { mkdir, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import type { PtyBridge } from '../../terminals';
import * as testing from '../testing';
import { localCheckout } from './m6-checkout-fixture';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { checkoutFixture } from '../../../../test/fixtures/git';
import { desktopFixture } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 1, L20 §5: compose the signed %s project through a local caller, then reopen it',
  async (format) => {
    const app = await desktop();
    const { root, git } = await checkoutFixture(app.home, format);
    const { code } = app.client;
    expect((await code.listHosts({})).map((h) => h.id)).toEqual(['hst_local']);
    expect((await code.listRepos({})).items).toEqual([]);
    const grant = await app.grant(root, 'directory');
    await expect(app.other.code.addProject({ path: grant })).rejects.toMatchObject({
      code: 'path.grant_invalid',
    });
    const { value: row } = await code.addProject({ path: grant });
    await expect(code.addProject({ path: grant })).rejects.toMatchObject({
      code: 'path.grant_invalid',
    });
    expect(row).toMatchObject({ objectFormat: format, trust: 'untrusted' });
    const repoId = row.id;
    const checkout = row.worktrees.find((w) => w.primary);
    if (!checkout) throw new Error('No primary worktree');
    const worktreeId = checkout.id;
    expect(await code.listTerminals({ worktreeId })).toEqual([]);
    const { agent } = await app.chat();
    const session = { kind: 'session' as const, agentIds: [agent.id], worktreeId };
    await expect(app.client.conversations.create(session)).rejects.toMatchObject({
      code: 'code.untrusted',
    });
    const { preview } = await code.getRepo({ repoId, preview: true });
    if (!preview) throw new Error('No project review');
    await code.trustProject({ repoId, reviewHash: preview.reviewHash });
    const { value: conversation } = await app.client.conversations.create(session);
    expect(conversation.worktreeId).toBe(worktreeId);
    const hash = await git('rev-parse', 'HEAD');
    await writeFile(join(root, 'a.md'), 'modified\n');
    const state = await code.sourceControl({ worktreeId });
    expect(state.recentCommits[0]?.sha).toBe(hash);
    expect(state.changes).toContainEqual(expect.objectContaining({ path: 'a.md', staged: false }));
    await app.restart();
    const reopened = await app.client.code.getRepo({ repoId });
    expect(reopened).toMatchObject({ trust: 'trusted', objectFormat: format });
    expect((await app.client.code.sourceControl({ worktreeId })).changes).toEqual(state.changes);
  },
);

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 43: send %s editor actions to the correct desktop bridge method',
  async (format) => {
    const app = await desktop();
    const { code } = app.client;
    const { root, worktreeId } = await localCheckout(app, format);
    await mkdir(join(root, 'Example.app'));
    await writeFile(join(root, 'Example.command'), 'fixture');
    await writeFile(join(root, 'script'), '#!/bin/sh\n', { mode: 0o755 });
    const open = (path: string) => code.openInEditor({ worktreeId, path });
    const calls = () =>
      app.hostBridge.calls.filter(
        (c) => c.method === 'os.openPath' || c.method === 'os.showItemInFolder',
      );
    await expect(open('absent.md')).rejects.toMatchObject({ code: 'code.path_denied' });
    expect(calls()).toEqual([]);
    const reveal = ['Example.app', 'Example.command', 'script'];
    for (const name of reveal) expect((await open(name)).value.revealed).toBe(true);
    expect((await open('a.md')).value.revealed).toBe(false);
    expect(calls()).toEqual([
      ...reveal.map((name) => ({
        method: 'os.showItemInFolder',
        params: { path: join(root, name) },
      })),
      { method: 'os.openPath', params: { path: join(root, 'a.md') } },
    ]);
  },
);

async function setupDesktop() {
  const launches: { args: readonly string[]; cwd: string }[] = [];
  const writes: string[] = [];
  const pty: PtyBridge = {
    async spawn({ args, cwd }) {
      launches.push({ args, cwd });
      return {
        pid: 1,
        pgid: null,
        processId: 'pty-setup',
        stdin: null,
        stdout: null,
        stderr: null,
        output: Readable.from([]),
        exited: Promise.resolve({ exitCode: 0, signal: null }),
        write(data) {
          writes.push(Buffer.from(data).toString('utf8'));
        },
        endInput: vi.fn(),
        kill: vi.fn(),
        stop: async () => ({ escalated: false }),
        pty: {
          pause: vi.fn(),
          resume: vi.fn(),
          resize: vi.fn(),
          snapshot: async () => ({ seq: 0, data: '' }),
        },
      };
    },
    close: vi.fn(),
  };
  const open = testing.openTestCore;
  const boot = vi
    .spyOn(testing, 'openTestCore')
    .mockImplementation((config, dir, opts) =>
      open(config, dir, { ...opts, ports: { ...opts?.ports, pty } }),
    );
  onTestFinished(() => {
    boot.mockRestore();
  });
  const bootIsolated = desktopFixture(
    () => startFakeProviderServer([...defaultRoutes]),
    undefined,
    undefined,
    (home) => ({
      discovery: 'path',
      env: { HOME: home, USERPROFILE: home, PATH: home },
    }),
  );
  const app = await bootIsolated();
  return { launches, app, writes };
}

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 4 and L20 AC 25: start only the reviewed %s setup in its worktree',
  async (format) => {
    const { launches, app } = await setupDesktop();
    const { code } = app.client;
    const setup = (root: string, command: string) =>
      writeFile(join(root, '.koda', 'worktree.json'), JSON.stringify({ setup: [command] }));
    const { root, repoId, worktreeId } = await localCheckout(app, format, async ({ root }) => {
      await mkdir(join(root, '.koda'));
      await setup(root, 'echo reviewed');
    });
    const run = () => code.runWorktreeScript({ worktreeId, kind: 'setup' });
    const review = async () => (await code.getRepo({ repoId, preview: true })).preview?.setup;
    const current = await review();
    if (!current) throw new Error('Missing setup review');
    expect(current.approved).toBe(false);
    await expect(run()).rejects.toMatchObject({ code: 'code.script_not_approved' });
    expect(launches).toEqual([]);
    const approve = () => code.approveScripts({ repoId, setupHash: current.hash });
    await approve();
    expect((await review())?.approved).toBe(true);
    const {
      value: { terminalId },
    } = await run();
    expect(launches).toHaveLength(1);
    expect(launches[0]?.cwd).toBe(root);
    expect(launches[0]?.args.at(-1)).toContain('echo reviewed');
    expect(await code.listTerminals({ worktreeId })).toContainEqual(
      expect.objectContaining({ id: terminalId, kind: 'setup', state: 'exited', exitCode: 0 }),
    );
    await setup(root, 'echo revised');
    expect((await review())?.approved).toBe(false);
    await expect(approve()).rejects.toMatchObject({ code: 'code.hash_stale' });
    await expect(run()).rejects.toMatchObject({ code: 'code.script_not_approved' });
    expect(launches).toHaveLength(1);
  },
);

it('L05 AC 34: prefill the installer without Enter and repeat detection when the shell exits', async () => {
  const { app, launches, writes } = await setupDesktop();
  const { runtimes } = app.client;
  const detected = () =>
    app.db
      .prepare("select path from runtime_installs where kind='codex' and host_id='hst_local'")
      .get();
  expect(detected()).toBeUndefined();
  await expect(
    runtimes.openInstaller({ kind: 'acp:acp_01J0000000000000000000000A' }),
  ).rejects.toMatchObject({
    code: 'runtime.no_installer',
  });
  expect(launches).toEqual([]);
  const {
    value: { terminalId },
  } = await runtimes.openInstaller({ kind: 'codex' });
  expect(launches).toHaveLength(1);
  expect(launches[0]?.args.join(' ')).not.toContain('chatgpt.com');
  expect(writes).toEqual([
    process.platform === 'win32'
      ? 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"'
      : 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
  ]);
  await expect.poll(detected).toEqual({ path: null });
  expect(await app.client.code.listTerminals({})).toContainEqual(
    expect.objectContaining({ id: terminalId, kind: 'signin', state: 'exited', exitCode: 0 }),
  );
});

it.skipIf(process.platform === 'win32')(
  'L05 §5.3: select one local CLI by file grant and keep the runtime disabled',
  async () => {
    const { app, launches } = await setupDesktop();
    const file = join(app.home, 'selected');
    await writeFile(file, "#!/bin/sh\necho '2.1.351 (Claude Code)'\n", { mode: 0o700 });
    const kind = 'claude-cli';
    const path = await app.grant(file);
    const { runtimes } = app.client;
    await expect(app.other.runtimes.setPath({ kind, path })).rejects.toMatchObject({
      code: 'path.grant_invalid',
    });
    expect((await runtimes.setPath({ kind, path })).value).toMatchObject({
      installed: true,
      version: '2.1.351',
      supported: true,
      flagEnabled: false,
    });
    const old = join(app.home, 'unsupported');
    await writeFile(old, "#!/bin/sh\necho '1.0.0 (Claude Code)'\n", { mode: 0o700 });
    await expect(runtimes.setPath({ kind, path: await app.grant(old) })).rejects.toMatchObject({
      code: 'runtime.version_unsupported',
    });
    expect((await runtimes.list({})).find((entry) => entry.kind === kind)).toMatchObject({
      version: '2.1.351',
      supported: true,
    });
    expect((await runtimes.detect({ kind })).value).toMatchObject([
      { installed: true, version: '2.1.351', flagEnabled: false },
    ]);
    expect(launches).toEqual([]);
  },
);
