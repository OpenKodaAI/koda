import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { fillGitCredential, fixtureGit } from '../../../../test/fixtures/git';
import type { ProjectGitDeps } from '../../code';
import type { OAuthTransport } from '../../provider-net';
export const host = 'gitlab.com';
const path = 'team/app.git';
const origin = 'https://' + host;
const remote = origin + '/' + path;
export const branch = 'feature/topic';
const ref = 'refs/heads/' + branch;
export const pinned = '93.184.216.34';
export type Format = 'sha1' | 'sha256';

export function api(token: string, format: Format, steps: string[]): OAuthTransport {
  const base = origin + '/api/v4';
  return {
    checkOAuth: vi.fn(),
    async send(req) {
      if (req.method !== 'GET' || req.headers.get('private-token') !== token)
        return new Response(null, { status: 401 });
      if (req.url === base + '/user') return Response.json({ id: 73, username: 'tester' });
      if (req.url === base + '/personal_access_tokens/self')
        return Response.json({
          active: true,
          revoked: false,
          user_id: 73,
          scopes: ['api', 'read_user', 'read_repository', 'write_repository'],
        });
      if (req.url === base + '/projects/4') {
        steps.push('project');
        return Response.json({
          id: 4,
          path_with_namespace: 'team/app',
          repository_object_format: format,
        });
      }
      if (req.url === base + '/projects/4/repository/branches/' + encodeURIComponent(branch)) {
        steps.push('branch');
        return Response.json({ name: branch, protected: false, can_push: true });
      }
      return new Response(null, { status: 404 });
    },
  };
}

export async function repositories(home: string, format: Format) {
  const dir = await realpath(home);
  const root = join(dir, 'app');
  const bare = join(dir, 'peer.git');
  await mkdir(root);
  const git = await fixtureGit(root);
  const objects = '--object-format=' + format;
  await git('init', '-b', branch, objects);
  await git('config', 'user.name', 'Tester');
  await git('config', 'user.email', 'test@example.invalid');
  await git('init', '--bare', objects, bare);
  const commit = async (text: string) => {
    await writeFile(join(root, 'note.txt'), text + '\n');
    await git('add', '--', 'note.txt');
    await git('commit', '-m', text);
    return (await git('rev-parse', 'HEAD')).trim();
  };
  const before = await commit('original');
  await git('push', bare, 'HEAD:' + ref);
  const sha = await commit('approved');
  await git('remote', 'add', 'origin', remote);
  const tip = async () => (await git('-C', bare, 'rev-parse', ref)).trim();
  expect(before).not.toBe(sha);
  expect(sha).toHaveLength(format === 'sha256' ? 64 : 40);
  return { root, bare, git, before, sha, tip };
}
export type Peer = Awaited<ReturnType<typeof repositories>>;
export type Exec = ProjectGitDeps['workspace']['exec'];

function reply(body: string) {
  return {
    pid: 1,
    pgid: 1,
    output: (async function* () {
      yield Buffer.from(body);
    })(),
    exited: Promise.resolve({ exitCode: 0, signal: null }),
    kill() {},
    write() {},
    endInput() {},
  };
}

// Only Git's final wire operations are translated to the disposable bare peer.
// The app still resolves origin, pins the target, checks HEAD and calls its credential helper.
export function wire(peer: Peer, token: string, steps: string[]): Exec {
  return async (file, args, options) => {
    options.signal.throwIfAborted();
    expect(file).toBe('git');
    expect(options.cwd).toBe(peer.root);
    expect(options.owner).toBe('git');
    expect(options.runId).toBeTruthy();
    expect(options.stepId).toBeTruthy();
    expect(options.env.GIT_ALLOW_PROTOCOL).toBe('https');
    expect(args.filter((v) => v.startsWith('http.sslVerify='))).toEqual(['http.sslVerify=true']);
    expect(args.includes('http.curloptResolve=' + host + ':443:' + pinned)).toBe(true);
    const helper = 'credential.helper=';
    const installed = args.findLast((v) => v.startsWith(helper))?.slice(helper.length);
    if (!installed) throw new Error('Missing project helper');
    const query = args.includes('ls-remote');
    const cmd = query ? 'ls-remote' : 'push';
    const expected = query
      ? [cmd, '--refs', '--end-of-options', remote, ref]
      : [
          cmd,
          '--porcelain',
          '--no-recurse-submodules',
          '--end-of-options',
          'origin',
          'HEAD:' + ref,
        ];
    const argv = args.slice(args.indexOf(cmd));
    expect(argv).toEqual(expected);
    const filled = await fillGitCredential(installed.replaceAll('\\ ', ' '), host, path);
    expect(filled.split(/\r?\n/).includes('password=' + token)).toBe(true);
    options.signal.throwIfAborted();
    argv[argv.indexOf('--end-of-options') + 1] = peer.bare;
    steps.push(cmd);
    return reply(await peer.git(...argv));
  };
}
