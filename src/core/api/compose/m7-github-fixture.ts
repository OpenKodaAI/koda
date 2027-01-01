import { createHmac } from 'node:crypto';
import { makeCanary } from '../../../../test/canaries';
import { checkoutFixture } from '../../../../test/fixtures/git';
import type { Desktop } from './m4-fixture';
import { tokenAccount } from './m5-grants-fixture';
import { eventDesk, hookAddress, vendorDesktop } from './m7-events-fixture';

/** One repository at a fake GitHub, open and trusted on a desktop. */

const old = '2025-12-01T00:00:00Z';
const user = { login: 'alice' };

export const issue = (number: number, patch: object = {}) => ({
  number,
  title: `Issue ${number}`,
  state: 'open',
  user,
  labels: [],
  comments: 0,
  created_at: old,
  updated_at: old,
  ...patch,
});
const branch = (sha: string, ref: string) => ({ sha, ref, repo: { full_name: 'acme/app' } });
export const pull = (patch: object = {}) => ({
  number: 3,
  title: 'Topic',
  state: 'open',
  user,
  head: branch('1'.repeat(40), 'topic'),
  base: branch('2'.repeat(40), 'main'),
  created_at: old,
  updated_at: old,
  additions: 4,
  deletions: 1,
  commits: 1,
  changed_files: 1,
  ...patch,
});

interface Hook {
  id: number;
  config: { url: string; secret: string };
}

function gitHubVendor(token: string) {
  const state = {
    issues: [issue(1)] as { number: number }[],
    pulls: [pull()] as { number: number }[],
    hooks: [] as Hook[],
    /** What the token may do with webhooks. */
    hookStatus: 201,
    /** The vendor does not answer about webhooks. */
    hang: false,
    /** The person took the token back at the vendor. */
    revoked: false,
    unchanged: 0,
  };
  async function hooks(request: Request, id: string | undefined): Promise<Response> {
    if (state.hang)
      return new Promise<Response>((_resolve, reject) => {
        const stop = () => reject(request.signal.reason as Error);
        if (request.signal.aborted) stop();
        else request.signal.addEventListener('abort', stop);
      });
    if (state.hookStatus !== 201) return new Response(null, { status: state.hookStatus });
    if (request.method === 'GET') return Response.json(state.hooks);
    if (request.method === 'DELETE') {
      state.hooks = state.hooks.filter((hook) => String(hook.id) !== id);
      return new Response(null, { status: 204 });
    }
    const hook = {
      id: state.hooks.length + 1,
      ...((await request.json()) as Omit<Hook, 'id'>),
    };
    state.hooks.push(hook);
    return Response.json({ id: hook.id }, { status: 201 });
  }
  function vendor(request: Request, url: URL): Response | Promise<Response> {
    if (state.revoked || !request.headers.get('authorization')?.endsWith(token))
      return new Response(null, { status: 401 });
    if (url.pathname === '/user')
      return Response.json({ id: 7, login: 'bob', name: 'Bob' }, { headers: scopes });
    const path = url.pathname.replace('/repos/acme/app', '');
    if (path === '') return Response.json({ id: 9, full_name: 'acme/app', default_branch: 'main' });
    const hook = /^\/hooks(?:\/(\d+))?$/.exec(path);
    if (hook) return hooks(request, hook[1]);
    const one = /^\/(issues|pulls)\/(\d+)$/.exec(path);
    if (one) {
      const all = one[1] === 'pulls' ? state.pulls : state.issues;
      const found = all.find(({ number }) => number === Number(one[2]));
      return found ? Response.json(found) : new Response(null, { status: 404 });
    }
    const all = { '/issues': state.issues, '/pulls': state.pulls, '/releases': [] }[path];
    if (all === undefined)
      return Response.json(path === '/actions/runs' ? { workflow_runs: [] } : []);
    const etag = `"${createHmac('sha256', 'etag').update(JSON.stringify(all)).digest('hex')}"`;
    if (request.headers.get('if-none-match') === etag) {
      state.unchanged += 1;
      return new Response(null, { status: 304 });
    }
    return Response.json(all, { headers: { etag } });
  }
  return { state, vendor };
}
const scopes = { 'x-oauth-scopes': 'repo, workflow' };

export async function gitHubDesktop(
  desktop: () => Promise<Desktop>,
  agentOf = async (t: Desktop) => (await t.chat()).agent,
) {
  const token = makeCanary();
  const gitHub = gitHubVendor(token);
  const { t, requests } = await vendorDesktop(desktop, { 'api.github.com': gitHub.vendor });
  const agent = await agentOf(t);
  const accountId = await tokenAccount(t, 'github', token);
  const { code } = t.client;
  const { value: profile } = await code.createGitProfile({
    label: 'Tester',
    provider: 'github',
    accountId,
    authorName: 'Tester',
    authorEmail: 'test@example.invalid',
    signing: { kind: 'none' },
  });
  /** A copy of `acme/<name>` in a folder of its own, trusted. */
  async function open(name: string, folder = t.home) {
    const { git, root } = await checkoutFixture(folder, 'sha1');
    await git('remote', 'add', 'origin', `https://github.com/acme/${name}.git`);
    await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    const { value: repo } = await code.addProject({ path: await t.grant(root, 'directory') });
    await code.updateProject({ repoId: repo.id, gitProfileId: profile.id });
    const { preview } = await code.getRepo({ repoId: repo.id, preview: true });
    if (!preview) throw new Error('Missing review');
    await code.trustProject({ repoId: repo.id, reviewHash: preview.reviewHash });
    return repo.id;
  }
  const repoId = await open('app');

  const desk = eventDesk(t);
  const trigger = (event: string) => ({
    trigger: {
      kind: 'event' as const,
      source: 'github',
      event,
      accountId: accountId as never,
      scope: { kind: 'repository' as const, ids: [repoId] },
    },
  });
  /** The webhook that Koda makes at the vendor. */
  async function webhook() {
    const port = await hookAddress(t);
    const { value } = await t.client.eventSubscriptions.register({
      source: 'github',
      accountId: accountId as never,
      resource: `repo:${repoId}`,
      registration: 'koda',
    });
    async function deliver(event: string, body: object, delivery: string) {
      const [hook] = gitHub.state.hooks;
      if (!hook) throw new Error('No webhook');
      const text = JSON.stringify(body);
      const digest = createHmac('sha256', hook.config.secret).update(text).digest('hex');
      // eslint-disable-next-line no-restricted-globals -- the test is the vendor outside of Koda
      const answer = await fetch(`http://127.0.0.1:${port}${new URL(hook.config.url).pathname}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': event,
          'x-github-delivery': delivery,
          'x-hub-signature-256': `sha256=${digest}`,
        },
        body: text,
      });
      return answer.status;
    }
    return { ...value, deliver };
  }
  /** The poll came back once more and found nothing new. Git answers in real time meanwhile. */
  const unchanged = async (step = 5_000, interval = 50) => {
    const before = gitHub.state.unchanged;
    await desk.until(() => gitHub.state.unchanged > before, step, interval);
  };
  return {
    ...{ t, requests, agent, repoId, accountId, gitHub, open },
    ...{ trigger, webhook, unchanged, ...desk },
  };
}
