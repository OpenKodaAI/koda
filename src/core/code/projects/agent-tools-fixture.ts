import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gitFixture } from '../testing';
import { KodaError } from '../../kernel';
import { createProjectGit, type ProjectGitDeps } from '../git';
import { fixture, caller } from './fixture';
import { createProjects } from './index';
import type { GitToolAction, GitToolContext, ObjectFormat } from '../ports';

export function agentProjects<T extends Parameters<typeof fixture>[0] & { close(): void }>(
  migratedTestDb: () => T,
  seedToolRun: (t: T) => Pick<GitToolContext, 'sessionId' | 'agentId' | 'runId'>,
) {
  return async function project(
    format: ObjectFormat,
    onTestFinished: (cb: () => Promise<void>) => void,
    options: { programs?: boolean; separatePushUrl?: boolean } = {},
  ) {
    const t = migratedTestDb();
    const f = await fixture(t, format);
    const { d: original } = await gitFixture(t, {
      PATH: process.env.PATH,
      HOME: t.dir,
      USERPROFILE: t.dir,
      XDG_CONFIG_HOME: t.dir,
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      PATHEXT: process.env.PATHEXT,
      // The settings of this computer are not the ones of a test: Git for Windows has `autocrlf` there.
      GIT_CONFIG_SYSTEM: process.env['GIT_CONFIG_SYSTEM'],
    });
    const d: ProjectGitDeps = {
      ...original,
      authorize: async () => ({ host: 'forge.invalid', port: 443, address: '8.8.8.8' }),
    };
    const sandboxed: string[][] = [];
    const calls: string[][] = [];
    const transfers: string[][] = [];
    const peer = {
      response: '',
      code: 0,
      protected: undefined as boolean | undefined,
      lookups: 0,
      allowed: true,
    };
    function reply(body: string, exitCode = 0) {
      return {
        pid: 1,
        pgid: 1,
        output: (async function* () {
          yield Buffer.from(body);
        })(),
        exited: Promise.resolve({ exitCode, signal: null }),
        kill() {},
        write() {},
        endInput() {},
      };
    }
    const exec = d.workspace.exec;
    d.workspace.exec = async (file, argv, options) => {
      calls.push([...argv]);
      if (options.sandboxed) {
        sandboxed.push([...argv]);
        throw new KodaError('guardrail.denied');
      }
      if (argv.includes('help')) return reply('http.curloptResolve\n');
      if (options.env.GIT_ALLOW_PROTOCOL) {
        transfers.push([...argv]);
        return reply(peer.response, peer.code);
      }
      return exec(file, argv, options);
    };
    const { deps, root } = f;
    const config = join(root, '.git/config');
    await appendFile(config, '\n[user]\nname=Test\nemail=test@example.invalid\n');
    if (options.programs) {
      await appendFile(config, '\n[merge "custom"]\n driver=fixture-driver\n');
      await writeFile(join(root, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    await f.git('remote', 'add', 'origin', 'https://forge.invalid/org/repo.git');
    await f.git('remote', 'add', 'another', 'git@other.invalid:org/next.git');
    await f.git('remote', 'add', 'public', 'https://forge.invalid/public/other.git');
    if (options.separatePushUrl)
      await f.git(
        'remote',
        'set-url',
        '--push',
        'origin',
        'https://forge.invalid/org/different.git',
      );
    deps.git = createProjectGit(d);
    deps.protectedBranch = async () => {
      peer.lookups++;
      return peer.protected;
    };
    deps.settings = { get: (name) => (name === 'git.coAuthor' ? true : undefined) };
    const p = createProjects(deps);
    onTestFinished(async () => {
      await p.close();
      t.close();
    });
    const {
      value: { id: repoId },
    } = await p.service.addProject({ path: 'a'.repeat(22) }, caller);
    const { preview } = await p.service.getRepo({ repoId, preview: true }, caller);
    await p.service.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' }, caller);
    const worktreeId = p.access.primary(repoId).worktreeId;
    const ids = seedToolRun(t);
    t.db.write(({ conn }) =>
      conn
        .prepare("update conversations set kind='session',worktree_id=?,active_session_id=?")
        .run(worktreeId, ids.sessionId),
    );
    const ctx = {
      ...ids,
      stepId: t.ids.next('stp'),
      root,
      hostId: null,
      allowHost: () => peer.allowed,
    };
    const signal = new AbortController().signal;
    const plan = (action: GitToolAction) => p.gitTools.prepare(action, ctx, signal);
    const run = async (action: GitToolAction) =>
      (await plan(action)).perform(signal, () => {}, false);
    calls.length = 0;
    return {
      ...f,
      t,
      p,
      worktreeId,
      ids,
      ctx,
      calls,
      signal,
      plan,
      run,
      config,
      d,
      repoId,
      transfers,
      peer,
      sandboxed,
    };
  };
}
