import { createProjects } from './index';
import { literalPathspecs } from '../git';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createEventStore } from '../../db';
import { createDomainBus, KodaError, type Clock, type IdGenerator } from '../../kernel';
import type { Db, ChangeFeed } from '../../db';
import { createProcesses, type ProcessesDeps } from '../../processes';
import { isListedEnvName } from '../../secrets';
import { createLocalWorkspace, rootsGuard } from '../../workspace';
import type { GitInvocation, ObjectFormat } from '../ports';
import type { ProjectsDeps } from './ports';

export const caller = { clientId: 'test', principal: 'local-desktop' } as const;
export async function fixture(
  t: {
    clock: Clock;
    ids: IdGenerator;
    logger: ProcessesDeps['logger'];
    db: Db;
    feed: ChangeFeed;
    dir: string;
  },
  format: ObjectFormat,
) {
  const root = join(t.dir, 'repo');
  await mkdir(root);
  const { spawner } = createProcesses({
    ...t,
    bootId: 'fixture',
    envPolicy: { isAllowedName: isListedEnvName },
  });
  const run = async ({
    argv,
    cwd,
    indexFile,
    stdin,
    identity,
    acceptExit,
    signal,
    transfer,
  }: GitInvocation) => {
    if (transfer) throw new KodaError('git.network');
    signal.throwIfAborted();
    const name = identity?.authorName ?? 'Test',
      email = identity?.authorEmail ?? 'test@example.invalid';
    const proc = await spawner.spawn({
      command: 'git',
      owner: 'tool',
      runId: null,
      stepId: null,
      sandboxed: false,
      cwd,
      args: [...literalPathspecs(argv), ...argv],
      env: {
        PATH: process.env.PATH ?? '',
        HOME: t.dir,
        GIT_AUTHOR_NAME: name,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: name,
        GIT_COMMITTER_EMAIL: email,
        GIT_CONFIG_GLOBAL: join(t.dir, 'empty'),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
    });
    proc.stdin?.end(stdin);
    proc.stderr?.resume();
    const bytes: Buffer[] = [];
    if (proc.stdout) for await (const b of proc.stdout) bytes.push(b);
    const { exitCode } = await proc.exited;
    if (exitCode === null || !(acceptExit ?? [0]).includes(exitCode))
      throw new Error('fixture git ' + argv.join(' ') + ' exit ' + exitCode);
    return { stdout: Buffer.concat(bytes), exitCode };
  };
  const git = async (...argv: GitInvocation['argv']) =>
    (await run({ cwd: root, signal: new AbortController().signal, argv })).stdout.toString().trim();
  await git('init', '-b', 'main', '--object-format=' + format);
  await writeFile(join(root, 'a.md'), 'base\n');
  await git('add', '--', 'a.md');
  await git('commit', '-m', 'base');
  const grants = new Map<string, string>();
  const deps: ProjectsDeps = {
    ...t,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    hosts: () => [{ id: 'hst_local', name: 'test', kind: 'local', status: 'online' }],
    userName: () => 'Tester',
    settings: { get: () => undefined },
    workspace: createLocalWorkspace({
      guard: rootsGuard({ readRoots: [], writeRoots: [t.dir], denylist: [] }),
      clock: t.clock,
      token: () => t.ids.ulid(),
      trashDir: join(t.dir, 'trash'),
      sandbox: 'active',
      forcePollingWatch: true,
    }),
    git: {
      run,
      inspect: async () => ({ gitConfigHash: 'a'.repeat(64), entries: [] }),
      validate(v) {
        if (!v || v.startsWith('-') || v.includes('..')) throw new KodaError('git.invalid_ref');
      },
      oid(v, f) {
        if (!/^[0-9a-f]+$/.test(v) || v.length !== (f === 'sha1' ? 40 : 64))
          throw new KodaError('git.invalid_ref');
        return v;
      },
    },
    grants: { redeem: () => ({ kind: 'directory', path: root }) },
    trust: {
      forbidden: async (path) => path === t.dir || t.dir.startsWith(path + '/'),
      preview: async () => ({ configFiles: ['AGENTS.md'], configHash: null }),
      current: (path) => grants.get(path),
      async sign(path, digest, _p, write, review) {
        if (grants.get(path) !== review.prior) throw new KodaError('code.hash_stale');
        const result = t.db.write((tx) => {
          grants.set(path, digest);
          return write(tx);
        });
        return result;
      },
      async revoke(path, _p, write, expectedDigest) {
        if (grants.get(path) === expectedDigest) grants.delete(path);
        return t.db.write(write);
      },
    },
    allowed: (path) => path.startsWith(t.dir),
    redact: (s) => s.replaceAll('FAKE_TOKEN', '***'),
    worktreePath: join(t.dir, 'trees'),
    async createParent(path, recheck) {
      recheck();
      await deps.workspace.mkdir(path);
    },
    runTempRoot: join(t.dir, 'run'),
    provider: () => undefined,
    account: () => undefined,
    open: async () => {},
    sendNotes: async () => {
      throw new KodaError('code.no_session');
    },
    forge: {
      status: () => ({ state: 'no-account' }),
      cacheScope: () => 'current',
      issueTitle: async () => 'Fix this case',
      pullSource: async () => {
        throw new KodaError('forge.not_found');
      },
      refresh() {},
    },
    terminals: { runScript: async () => ({ id: t.ids.next('trm'), exitCode: 0 }) },
  };
  const copy = {
    root,
    format,
    mainRoot: root,
    git: true,
    repoId: t.ids.next('rep'),
    worktreeId: t.ids.next('wtr'),
    hostId: null,
  };
  return { deps, git, copy, root, grants };
}

export async function setup<T extends Parameters<typeof fixture>[0] & { close: () => void }>(
  t: T,
  format: ObjectFormat,
  onTestFinished: (cb: () => Promise<void>) => void,
) {
  const f = await fixture(t, format);
  const { deps, root, git } = f;
  await git('remote', 'add', 'origin', 'https://bitbucket.org/acme/demo.git');
  await mkdir(join(root, '.koda'));
  await writeFile(
    join(root, '.koda/worktree.json'),
    JSON.stringify({
      include: ['../outside', 'alias'],
      link: ['modules'],
      setup: ['echo setup'],
      archive: ['echo archive'],
    }),
  );
  const p = createProjects(deps);
  onTestFinished(async () => {
    await p.close();
    t.close();
  });
  const api = p.service;
  const { value } = await api.addProject({ path: 'a'.repeat(22) }, caller);
  const repoId = value.id;
  const { preview } = await api.getRepo({ repoId, preview: true }, caller);
  await api.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' }, caller);
  const scripts: string[] = [];
  deps.terminals.runScript = async (input) => {
    scripts.push(input.kind);
    if (!p.access.scriptTarget(input.worktreeId).root.includes('trees'))
      throw new Error('Wrong script target');
    return { id: t.ids.next('trm'), exitCode: input.kind === 'setup' ? 1 : 0 };
  };
  const approve = () =>
    api.approveScripts(
      { repoId, setupHash: preview?.setup?.hash ?? '', archiveHash: preview?.archive?.hash ?? '' },
      caller,
    );
  return { ...f, t, p, repoId, api, approve, scripts };
}
