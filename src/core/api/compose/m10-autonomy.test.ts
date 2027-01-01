import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { findIn, fire, give, keyOf, optIn, runsHere } from './m10-autonomy-fixture';
import { lie, mirrorPair, said } from './m10-mirror-fixture';

/** A host that fires an installed automation while its desktop is away (L24b §5.33). */

const TIME = { timeout: 30_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')('a host on its own', TIME, () => {
  it('fires on time with the desktop away, with a key from its vault', async () => {
    const h = await pair();
    await optIn(h);
    const one = await give(h);
    await h.load([said('All quiet'), said('Still quiet')]);
    await h.away();
    const fired = { status: 'success', run: 'completed', kind: 'autonomous' };
    expect(await fire(h, one.id, 2)).toMatchObject([
      {
        ...{ ...fired, install_id: one.installId },
        occurrence_key: expect.stringMatching(/^s:/) as string,
      },
      { ...fired, install_id: one.installId },
    ]);
    expect(findIn(h.p.space, keyOf(h))).toEqual([]);
    const opened = h.host
      .prepare("select payload from events where name = 'host.vault_used'")
      .pluck();
    expect(opened.all()).toHaveLength(2);
  });

  it('L24b AC 62: a run that no install explains, or with an id in use, takes nothing from here', async () => {
    const h = await pair();
    await optIn(h);
    const here = await h.talk('Followed');
    await h.load([said('First'), said('Alone'), said('Second'), said('Third')]);
    await h.ask(here, 'Hello');
    const { runId } = h.t.db
      .prepare('select id as runId from runs where conversation_id = ?')
      .get(here) as { runId: string };
    const one = await give(h);
    await h.away();
    const [fired] = await fire(h, one.id, 1);
    expect(fired).toMatchObject({ run: 'completed', kind: 'autonomous' });
    // It names an install that this desktop never gave it.
    h.host
      .prepare("update link_runs set install_id = ? where kind = 'autonomous'")
      .run('01ARZ3NDEKTSV4RRFFQ69G5FAV');
    const rows = () =>
      ['conversations', 'sessions', 'runs', 'messages'].map(
        (table) => h.t.db.prepare(`select count(*) from ${table}`).pluck().get() as number,
      );
    const before = rows();
    await h.back();
    await h.until(() => h.mirror(here).sync_state).toBe('live');
    const denied = h.t.db.prepare("select payload from events where name = 'host.home_denied'");
    expect(
      denied
        .pluck()
        .all()
        .map((text) => JSON.parse(text as string) as object),
    ).toEqual([{ hostId: h.p.id, service: 'runs.after', reason: 'unknown_run' }]);
    expect(rows()).toEqual(before);
    expect(h.t.db.prepare('select 1 from runs where id = ?').get(fired?.run_id)).toBeUndefined();
    // The automation is there, so its history says that it ran, without a run to open.
    expect(runsHere(h, one.id)).toMatchObject([{ status: 'success', run_id: null }]);

    // Now it says that a run of this desktop, which is here already, was one of its own.
    const local = {
      id: runId,
      before: h.t.db.prepare('select * from runs where id = ?').get(runId),
    };
    const honest = lie(h, 'runs', 'after', (answer: { runs: Record<string, unknown>[] }) => {
      const last = answer.runs.at(-1);
      if (!last) return answer;
      const seq = last['runSeq'] as number;
      const claims = [
        { ...last, runSeq: seq + 1, runId: local.id, rootRunId: local.id, kind: 'autonomous' },
        { ...last, runSeq: seq + 2, runId: 'run_01ARZ3NDEKTSV4RRFFQ69G5FAV', kind: 'autonomous' },
      ];
      return { ...answer, runs: [...answer.runs, ...claims] };
    });
    await h.ask(here, 'And now?');
    honest();
    expect(h.mirror(here).sync_state).toBe('live');
    expect(h.t.db.prepare('select * from runs where id = ?').get(runId)).toEqual(local.before);
    const { here: mine, there } = h.logs(here);
    expect(mine.map(({ seq }) => seq)).toEqual(there.map(({ seq }) => seq));
  });
});
