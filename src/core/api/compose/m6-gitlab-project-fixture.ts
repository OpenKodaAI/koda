import { onTestFinished, vi } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { checkoutFixture } from '../../../../test/fixtures/git';
import * as testing from '../testing';
import type { Desktop } from './m4-fixture';
import { tokenAccount } from './m5-grants-fixture';
import { api, host, branch, type Format } from './m6-native-gitlab-fixture';

const at = '2026-01-01T00:00:00Z';
const author = { username: 'tester' };
export function mergeRequest(sha: string) {
  return {
    iid: 3,
    sha,
    title: 'Topic',
    state: 'opened',
    author,
    source_project_id: 4,
    target_project_id: 4,
    source_branch: branch,
    target_branch: 'main',
    created_at: at,
    updated_at: at,
  };
}

type ProjectReply = (request: Request, path: string) => Response | Promise<Response>;
export async function gitLabProject(
  desktop: () => Promise<Desktop>,
  format: Format,
  reply: ProjectReply,
  identity?: () => Response | undefined,
) {
  const token = makeCanary();
  const transport = api(token, format, []);
  const send = transport.send;
  const base = 'https://' + host + '/api/v4/projects/' + encodeURIComponent('team/app');
  transport.send = async (request, policy) => {
    if (request.headers.get('private-token') !== token) return new Response(null, { status: 401 });
    const endpoint = request.url.split('?')[0];
    if (endpoint === 'https://' + host + '/api/v4/user' && identity)
      return identity() ?? send(request, policy);
    if (request.method === 'GET' && endpoint === base)
      return Response.json({
        id: 4,
        path_with_namespace: 'team/app',
        repository_object_format: format,
      });
    if (endpoint?.startsWith(base + '/')) return reply(request, endpoint.slice(base.length));
    return send(request, policy);
  };
  const open = testing.openTestCore;
  const boot = vi.spyOn(testing, 'openTestCore').mockImplementation((config, dir, options) =>
    open(config, dir, {
      ...options,
      connections: { transport },
      ports: {
        ...options?.ports,
        network: {
          ...options?.ports?.network,
          // Git is a program of its own, which no guard of this process holds back. A name without
          // an address keeps it off the real host; the API goes through `transport`.
          resolver: async () => [],
        },
      },
    }),
  );
  onTestFinished(() => {
    boot.mockRestore();
  });
  const app = await desktop();
  const { git, root } = await checkoutFixture(app.home, format);
  await git('remote', 'add', 'origin', 'https://' + host + '/team/app.git');
  await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  await git('switch', '--no-track', '-c', branch, 'main');
  await git('config', 'branch.' + branch + '.remote', 'origin');
  await git('config', 'branch.' + branch + '.merge', 'refs/heads/' + branch);
  const accountId = await tokenAccount(app, 'gitlab', token);
  const { code } = app.client;
  const { value: profile } = await code.createGitProfile({
    label: 'Tester',
    provider: 'gitlab',
    accountId,
    authorName: 'Tester',
    authorEmail: 'test@example.invalid',
    signing: { kind: 'none' },
  });
  const { value: repo } = await code.addProject({ path: await app.grant(root, 'directory') });
  const repoId = repo.id;
  await code.updateProject({ repoId, gitProfileId: profile.id });
  const { preview } = await code.getRepo({ repoId, preview: true });
  if (!preview) throw new Error('Missing review');
  const { value } = await code.trustProject({ repoId, reviewHash: preview.reviewHash });
  const tree = value.worktrees.find((w) => w.primary);
  if (!tree) throw new Error('Missing primary checkout');
  return {
    app,
    code,
    tree,
    root,
    git,
    repoId,
    accountId,
    reconnect: () => tokenAccount(app, 'gitlab', token, accountId),
    signIn: () => tokenAccount(app, 'gitlab', token),
  };
}

export const firstLine = 'início: ação\n';
export const lastLine = 'failed: ação\n';
export function deliveryPeer() {
  let hash = '';
  let updatedAt = at;
  const issue = {
    iid: 23,
    title: 'Investigate test',
    state: 'opened',
    author,
    description: 'A failing check',
    created_at: at,
    updated_at: at,
    user_notes_count: 1,
    labels: [],
  };
  const job = { id: 41, name: 'verify', status: 'failed', stage: 'Test' };
  function reply(request: Request, route: string) {
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    const pipeline = {
      id: 25,
      sha: hash,
      ref: branch,
      created_at: at,
      updated_at: updatedAt,
      status: 'failed',
      source: 'push',
    };
    const pages: Record<string, unknown> = {
      '/issues': [issue],
      '/issues/23': issue,
      '/issues/23/notes': [{ id: 73, author, created_at: at, body: 'Reproducible' }],
      '/pipelines': [pipeline],
      '/pipelines/25': pipeline,
      '/pipelines/25/jobs': [job],
      ['/repository/commits/' + hash]: { id: hash, message: 'Fixture commit' },
      '/jobs/41': { ...job, pipeline: { id: pipeline.id, sha: hash } },
    };
    if (route === '/jobs/41/trace') return new Response(firstLine + lastLine);
    return Object.hasOwn(pages, route)
      ? Response.json(pages[route])
      : new Response(null, { status: 404 });
  }
  return {
    reply,
    retry() {
      updatedAt = '2026-01-01T00:00:01Z';
    },
    head(value: string) {
      hash = value;
    },
  };
}
