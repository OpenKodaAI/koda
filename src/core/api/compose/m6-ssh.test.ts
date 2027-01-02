import { expect, it, onTestFinished, vi } from 'vitest';
import { createProjectGit, type GitInvocation, type WorkingCopy } from '../../code';
import { migratedTestDb, projectFixture } from '../../db/testing';
import { createDomainBus } from '../../kernel';
import { createRedactor } from '../../secrets';
import { createTerminals } from '../../terminals';
import { createLocalWorkspace, type Workspace } from '../../workspace';
import { assertContainer, channel, cwd, remote } from '../../../../test/fixtures/m6-ssh-channel';

const enabled = process.env['KODA_SSH_FIXTURE'] === 'isolated';
const hostId = 'hst_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const owner = { principal: 'local-desktop', clientId: 'local' } as const;
const exec: Workspace['exec'] = async (...args) => channel(...args);
const target = { kind: 'host', hostId } as const;
const never = async () => {
  throw new Error('unexpected file read');
};
/** Without LFS and without a review, nothing but Git reads the repository. */
const unread = { lstat: never, realpath: never, readNames: never, readFile: never };

it.runIf(enabled)(
  'L20 AC 20: status, commit and push reach the SSH workspace and its bare repository',
  async () => {
    const git = createProjectGit({
      workspace: {
        target,
        platform: 'linux',
        exec,
        ...unread,
      },
      hostId,
      env: { HOME: '/desktop', SSH_AUTH_SOCK: '/desktop/agent' },
      authorize: async () => {
        throw new Error('unexpected desktop authorization');
      },
    });
    const signal = AbortSignal.timeout(20000);
    const run = (argv: GitInvocation['argv'], transfer?: GitInvocation['transfer']) =>
      git.run({ cwd, signal, argv, ...(transfer ? { transfer } : {}) });
    expect((await run(['status', '--porcelain', '-z'])).stdout.toString()).toBe(
      '?? two words.txt\0',
    );
    await run(['add', '--', 'two words.txt']);
    await run(['commit', '-m', "fixture's first commit"]);
    expect((await run(['status', '--porcelain', '-z'])).stdout).toHaveLength(0);
    const head = (await run(['rev-parse', 'HEAD'])).stdout.toString().trim();
    expect(head).toMatch(/^[a-f0-9]{64}$/);
    await run(['push', '--end-of-options', 'origin', 'HEAD:refs/heads/main'], {
      direction: 'push',
      remote: 'origin',
    });
    expect(remote('git -C /tmp/origin.git rev-parse refs/heads/main')).toBe(head);
  },
);

it.runIf(enabled)(
  'L20 AC 24: a keyless Git fetch over the private SSH peer fails in under ten seconds',
  async () => {
    let batch = false;
    let exited = false;
    const fetch: Workspace['exec'] = async (file, args, options) => {
      const proc = await exec(file, args, options);
      if (args.includes('fetch')) {
        batch =
          options.env.GIT_SSH_COMMAND === 'ssh -o BatchMode=yes' && options.timeoutMs === 120_000;
        void proc.exited.then(
          ({ exitCode }) => {
            exited = exitCode === 128;
          },
          () => {
            exited = false;
          },
        );
      }
      return proc;
    };
    const git = createProjectGit({
      workspace: {
        target,
        platform: 'linux',
        exec: fetch,
        ...unread,
      },
      hostId,
      env: {},
      authorize: async () => {
        throw new Error('unexpected desktop authorization');
      },
    });
    const remote = 'no-key';
    const signal = AbortSignal.timeout(10000);
    const started = performance.now();
    await expect(
      git.run({
        cwd,
        signal,
        argv: ['fetch', '--no-recurse-submodules', '--end-of-options', remote],
        transfer: { direction: 'fetch', remote },
      }),
    ).rejects.toMatchObject({ code: 'git.ssh_auth_failed' });
    const elapsed = performance.now() - started;
    expect(batch).toBe(true);
    expect(exited).toBe(true);
    expect(elapsed).toBeLessThan(10000);
    console.warn('Keyless Git fetch rejection in ms', elapsed);
  },
);

it.runIf(enabled)(
  'L20 AC 20: reattach retains the exact tmux shell and close removes the session',
  async () => {
    assertContainer();
    const t = migratedTestDb();
    const worktreeId = projectFixture(t);
    const row = t.db.conn
      .prepare<[string], { repoId: string }>('select repo_id as repoId from worktrees where id=?')
      .get(worktreeId);
    if (!row) throw new Error('Missing test project');
    const { repoId } = row;
    const tree: WorkingCopy = {
      repoId,
      worktreeId,
      root: cwd,
      mainRoot: cwd,
      git: true,
      format: 'sha256',
      hostId,
    };
    const local = createLocalWorkspace({
      clock: t.clock,
      token: t.ids.ulid,
      guard: () => 'outside_scope',
      sandbox: 'unsandboxed',
      trashDir: t.dir,
      platform: 'linux',
    });
    const localSpawn = vi.spyOn(local, 'spawn');
    const localExec = vi.spyOn(local, 'exec');
    let link = new AbortController();
    let recover: ((id: string) => Promise<void>) | undefined;
    const sessions = createTerminals({
      ...t,
      settings: { get: () => 1000 },
      domainBus: createDomainBus(),
      env: {},
      home: '/tmp/peer',
      redactor: createRedactor(),
      blobs: {
        put: async () => {
          throw new Error('offline');
        },
        removeRef: vi.fn(),
        resolve: () => undefined,
        verify: async () => 'missing',
      },
      workspace: (id) => {
        if (id === undefined) return local;
        expect(id).toBe(hostId);
        return {
          ...local,
          target,
          exec,
          realpath: async (path) => path,
          lstat: async (path) =>
            path === cwd
              ? { kind: 'dir', size: 0, dev: 0, ino: 0, mtimeMs: 0, mode: 0, nlink: 1 }
              : null,
          listListeningPorts: async () => [],
          spawn: async ([file, ...args], opts) => {
            expect(opts.pty).toBeDefined();
            return channel(file ?? '', args, opts);
          },
        };
      },
      projects: () => ({ primary: () => tree, resolve: () => tree }),
      hosts: {
        connection: (id) =>
          id === hostId && !link.signal.aborted ? { tmux: true, signal: link.signal } : undefined,
        onConnected(callback) {
          recover = callback;
          return () => {
            recover = undefined;
          };
        },
      },
      pty: { spawn: vi.fn(), close: vi.fn() },
    });
    onTestFinished(async () => {
      await sessions.close();
      t.close();
    });
    const {
      value: { id },
    } = await sessions.service.createTerminal({ worktreeId, cols: 80, rows: 24 }, owner);
    const panes = () =>
      remote(
        "command -v tmux >/dev/null || exit 1; tmux list-panes -a -F '#{session_name} #{pane_pid} #{session_attached}' 2>/dev/null || test ! -S /tmp/tmux-$(id -u)/default || ! tmux has-session 2>/dev/null",
      );
    const marker = (phase: string) =>
      remote('test -f /tmp/' + phase + ' && cat /tmp/' + phase + ' || :');
    const ready = { timeout: 5000, interval: 100 };
    async function verifyInput(phase: string) {
      await sessions.service.writeTerminal(
        { id, data: 'printf %s "$$" > /tmp/' + phase + '\r' },
        owner,
      );
      await vi.waitFor(() => expect(marker(phase)).toMatch(/^\d+$/), ready);
      return marker(phase);
    }
    await vi.waitFor(() => expect(panes()).toMatch(new RegExp('^koda-' + id + ' \\d+ 1$')), ready);
    const before = panes();
    const pid = await verifyInput('before');
    link.abort();
    await vi.waitFor(() => expect(sessions.current(id)?.state).toBe('lost'), ready);
    await vi.waitFor(() => expect(panes()).toBe(before.slice(0, -1) + '0'), ready);
    link = new AbortController();
    expect(recover).toBeDefined();
    await recover?.(hostId);
    await vi.waitFor(() => expect(sessions.current(id)?.state).toBe('running'), ready);
    await vi.waitFor(() => expect(panes()).toBe(before), ready);
    expect(await verifyInput('after')).toBe(pid);
    await sessions.service.closeTerminal({ id }, owner);
    await vi.waitFor(() => expect(panes()).toBe(''), ready);
    expect(sessions.current(id)).toBeUndefined();
    expect(localSpawn).not.toHaveBeenCalled();
    expect(localExec).not.toHaveBeenCalled();
  },
);
