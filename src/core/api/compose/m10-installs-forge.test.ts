import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { firedBy, install, optIn, runsHere } from './m10-autonomy-fixture';
import { gitHubPair } from './m10-installs-events-fixture';
import { said } from './m10-mirror-fixture';
import { issue } from './m7-github-fixture';

/** An automation that follows a repository, on a host that has no copy of it (L18 §5.13.2). */

const TIME = { timeout: 90_000 };
const MINUTE = 60_000;
const start = () => startFakeProviderServer([...defaultRoutes]);

describe.skipIf(process.platform === 'win32')('a repository that a host follows', TIME, () => {
  it.each([
    ['one that it names', true],
    ['every one that is open here', false],
  ])('L18 §5.13.2: follows %s, without its files', async (_name, named) => {
    const d = await gitHubPair(start);
    const { h, gitHub, repoId } = d;
    const id = await d.on('issues.opened', named ? [repoId] : []);
    await optIn(h);
    await h.load([said('Seen')]);
    await install(h, id);
    await h.away();
    // What was there before is not new.
    await d.host(2 * MINUTE);
    expect(firedBy(h, id)).toEqual([]);

    const at = new Date(h.p.host.clock.now()).toISOString();
    gitHub.state.issues.unshift(issue(2, { created_at: at, updated_at: at, title: 'Crash' }));
    await d.host(3 * MINUTE);
    await h.until(() => firedBy(h, id)).toMatchObject([{ status: 'success' }]);
    await h.back();
    await h.until(() => runsHere(h, id)).toMatchObject([{ origin: 'host', status: 'success' }]);
    const [last] = h.host
      .prepare("select blocks from messages where author_kind = 'user' or author_agent_id is null")
      .all();
    expect(JSON.stringify(last)).toContain('Crash');
    // Nobody can open it there, and Git is never asked about it.
    const row = h.host.prepare('select path, trust from repos where id = ?').get(repoId);
    expect(row).toEqual({ path: `watched:${repoId}`, trust: 'untrusted' });
  });

  it('L18 §5.13.2: takes a project along that is opened later, when it means all', async () => {
    const d = await gitHubPair(start);
    const { h, repoId } = d;
    const [all, one] = [await d.on('issues.opened', []), await d.on('issues.closed')];
    await optIn(h);
    await install(h, all);
    await install(h, one);
    const scope = h.host.prepare('select event_scope from automations where id = ?').pluck();
    const followed = () =>
      [all, one].map((id) =>
        [...(JSON.parse(scope.get(id) as string) as { ids: string[] }).ids].sort(),
      );
    expect(followed()).toEqual([[repoId], [repoId]]);
    const other = await d.open('other');
    await h.until(followed).toEqual([[repoId, other].sort(), [repoId]]);
  });
});
