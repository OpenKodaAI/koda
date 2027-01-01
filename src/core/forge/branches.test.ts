import { it, expect } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { setup, caller, sha, pull } from './fixture';
const fixture = setup(migratedTestDb, seedToolRun);
const fullName = 'org/project';
const branch = 'feature/test-#x';
const other = '2'.repeat(40);
const repo = { full_name: fullName, id: 7, uuid: 'repo' };
const input = {
  expectedHeadSha: sha,
  expectedSourceBranch: branch,
  acceptNonAtomicHead: true as const,
};
type Provider = 'github' | 'gitlab' | 'bitbucket';
const endpoints = {
  github: '/git/refs/heads/feature/test-%23x',
  gitlab: '/repository/branches/feature%2Ftest-%23x',
  bitbucket: '/refs/branches/feature%2Ftest-%23x',
};
interface Flags {
  fork?: boolean;
  gone?: boolean;
  default?: string;
  name?: string;
  open?: boolean;
  head?: string;
  branchHead?: string;
  refName?: string;
  target?: string;
  protected?: boolean;
  missing?: boolean;
  status?: number;
  lost?: boolean;
  move?: string;
}
function scenario(provider: Provider, flags: Flags = {}) {
  const sent: string[] = [];
  const source = flags.fork ? { full_name: 'org/fork', uuid: 'other', id: 8 } : repo;
  const name = flags.name ?? branch;
  const defaultBranch = flags.default ?? 'main';
  const target = flags.target ?? 'main';
  const head = flags.head ?? sha;
  const branchHead = flags.branchHead ?? sha;
  const item = {
    ...pull,
    state: flags.open ? 'open' : 'merged',
    head: { sha: head, ref: name, repo: flags.gone ? null : source },
    base: { ref: target, repo },
    source_branch: name,
    target_branch: target,
    sha: head,
    source_project_id: flags.gone ? null : source.id,
    target_project_id: repo.id,
    source: { branch: { name }, commit: { hash: head }, repository: flags.gone ? null : source },
    destination: { branch: { name: target }, repository: repo },
  };
  const fx = fixture((req, path) => {
    if (req.method === 'DELETE') {
      sent.push(path);
      if (flags.lost) throw new TypeError('lost');
      return new Response(null, { status: flags.status ?? 204 });
    }
    if (path.endsWith('/3')) return Response.json(item);
    if (/\/(?:pulls|merge_requests|pullrequests)$/.test(path))
      return Response.json(provider === 'bitbucket' ? { values: [item] } : [item]);
    if (path.includes('/branches/') || path.includes('/git/ref/')) {
      if (flags.missing) return new Response(null, { status: 404 });
      return Response.json({
        name: flags.refName ?? name,
        protected: flags.protected ?? false,
        default: false,
        commit: { sha: branchHead, id: branchHead },
        target: { hash: branchHead },
        ref: 'refs/heads/' + (flags.refName ?? name),
        object: { type: 'commit', sha: flags.move ?? branchHead },
      });
    }
    return Response.json({
      ...repo,
      default_branch: defaultBranch,
      mainbranch: { name: defaultBranch },
    });
  }, provider);
  return {
    sent,
    list: async () => (await fx.service.listPulls(fx.list, caller)).items,
    run: (expectBranch: string = branch) =>
      fx.service.deleteMergedBranch(
        { ...fx.subject, ...input, expectedSourceBranch: expectBranch },
        caller,
      ),
  };
}

it.each(['github', 'gitlab', 'bitbucket'] as const)(
  'L20 §5.8: %s deletes only a confirmed head in the current repository',
  async (provider) => {
    const { run, sent } = scenario(provider);
    await expect(run()).resolves.toMatchObject({ value: { ok: true } });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.endsWith(endpoints[provider])).toBe(true);
  },
);
it.each(['github', 'gitlab', 'bitbucket'] as const)(
  'L20 §5.8: %s refuses forks, default and target branches, missing refs or changed heads',
  async (provider) => {
    for (const flags of [
      { fork: true },
      { gone: true },
      { default: branch },
      { target: branch },
      { head: other },
      { branchHead: other },
      { refName: 'different' },
      { name: 'renamed' },
      { missing: true },
      { open: true },
    ]) {
      const { run, sent } = scenario(provider, flags);
      await expect(run(), JSON.stringify(flags)).rejects.toMatchObject({
        code: expect.any(String),
      });
      expect(sent).toEqual([]);
    }
  },
);
it.each(['github', 'gitlab', 'bitbucket'] as const)(
  'R4057: %s says when the source branch is in another repository, even one that was deleted',
  async (provider) => {
    for (const [flags, fork] of [
      [{}, undefined],
      [{ fork: true }, true],
      [{ gone: true }, true],
    ] as const) {
      const items = await scenario(provider, { ...flags, open: true }).list();
      expect(items.map((p) => p.fork)).toEqual([fork]);
    }
  },
);
it('L20 §5.8: never interpolates untrusted ref segments or deletes protected or moving heads', async () => {
  for (const provider of ['github', 'gitlab'] as const) {
    const { sent, run } = scenario(provider, { protected: true });
    await expect(run()).rejects.toMatchObject({ code: 'forge.action_unsupported' });
    expect(sent).toEqual([]);
  }
  const moved = scenario('github', { move: other });
  await expect(moved.run()).rejects.toMatchObject({ code: 'forge.head_changed' });
  expect(moved.sent).toEqual([]);
  const unsafe = scenario('github', { name: 'a/../b' });
  await expect(unsafe.run('a/../b')).rejects.toMatchObject({ code: 'git.invalid_ref' });
  expect(unsafe.sent).toEqual([]);
});
it('L20 §5.8: never reports an accepted, missing or lost response as deletion or repeats an uncertain write', async () => {
  for (const flags of [{ status: 202 }, { status: 404 }, { lost: true }]) {
    const { sent, run } = scenario('github', flags);
    await expect(run()).rejects.toMatchObject({
      code: flags.status === 404 ? 'forge.not_found' : 'forge.unavailable',
    });
    if (flags.status !== 404)
      await expect(run()).rejects.toMatchObject({ code: 'run.outcome_unknown' });
    expect(sent).toHaveLength(1);
  }
});
