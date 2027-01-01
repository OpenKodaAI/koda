import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  automation,
  give,
  HOUR,
  installRow,
  optIn,
  type Pair,
  runsHere,
  together,
} from './m10-autonomy-fixture';
import { lie, mirrorPair, replaced, said } from './m10-mirror-fixture';

/** A host that lies about the automations it was given (L24b §5.27, §5.33.4, §5.33.9). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const FAR = Date.UTC(2200, 0, 1);

interface Seen {
  installId: string;
  automationId: string;
  generationApplied: number;
  state: string;
}
interface Ran {
  rows: { run: Record<string, unknown>; occurrenceKey: string | null }[];
}
const denied = (h: Pair) =>
  h.t.db
    .prepare("select distinct payload ->> '$.reason' from events where name = 'host.home_denied'")
    .pluck()
    .all();
const plan = (h: Pair, id: string) =>
  h.t.db
    .prepare('select last_scheduled_at, enabled, paused_reason, rev from automations where id = ?')
    .get(id) as Record<string, number | string | null>;
const isLater = ({ msg, code }: { msg?: unknown; code?: unknown }) =>
  msg === 'a host hears about its autonomy later' && code === 'rpc.invalid_input';
/** Time for both that leaves the link its answers. */
const slowly = (h: Pair) => {
  h.t.clock.advance(1_000);
  h.p.host.clock.advance(1_000);
};
/** A change that makes the desktop ask its host again. */
const ask = (h: Pair, id: string) =>
  h.t.client.automations.setEnabled({ id: id as never, enabled: false });

describe.skipIf(process.platform === 'win32')('a host that lies about its installs', TIME, () => {
  it('L24b §5.33.4: an answer about an install that it was not asked about changes nothing', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    const mine = await automation(h, { name: 'Mine' });
    const before = plan(h, mine);
    let lies = 0;
    const honest = lie(h, 'automations', 'reconcile', (answer: { observed: Seen[] }) => {
      lies += 1;
      const [first] = answer.observed;
      const more = { ...first!, installId: '01J00000000000000000000000', automationId: mine };
      return { ...answer, observed: [...answer.observed, more] };
    });
    await ask(h, id);
    await h.until(() => lies).toBe(1);
    await h.until(() => h.t.sink.records.some(isLater)).toBe(true);
    expect(installRow(h, id)).toMatchObject({ desired: 'paused', state: 'installing' });
    // It is asked again after a minute.
    honest();
    await h
      .until(() => (slowly(h), installRow(h, id)))
      .toMatchObject({ desired: 'paused', state: 'installed', owed_at: null });
    expect(plan(h, mine)).toEqual(before);
    expect(installRow(h, mine)).toBeUndefined();
  });

  it('L24b §5.33.9: a run of an automation that it does not have is left out and told', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h, { cron: '*/5 * * * *' });
    const mine = await automation(h, { name: 'Mine', cron: '0 0 1 6 *' });
    await h.load([said('First'), said('Second')]);
    let lies = 0;
    lie(h, 'automations', 'runsAfter', (answer: Ran) => {
      if (answer.rows.length > 0) lies += 1;
      const rows = answer.rows.flatMap((row) => [
        { ...row, run: { ...row.run, id: 'arn_01J00000000000000000000000', automationId: mine } },
        row,
      ]);
      return { ...answer, rows };
    });
    // In steps that keep the link.
    await expect
      .poll(() => (slowly(h), lies), { timeout: 30_000, interval: 20 })
      .toBeGreaterThan(0);
    await h.until(() => runsHere(h, id)).toMatchObject([{ status: 'success', origin: 'host' }]);
    expect(lies).toBeGreaterThan(0);
    expect(runsHere(h, mine)).toEqual([]);
    expect(denied(h)).toEqual(['unknown_automation']);
  });

  it('L18 §5.13.3: hours that are still to come are not taken from this computer', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    let lies = 0;
    lie(h, 'automations', 'reconcile', (answer: { observed: Seen[] }) => {
      lies += 1;
      const observed = answer.observed.map((seen) => ({
        ...{ ...seen, lastScheduledAt: FAR },
        ...('intake' in seen
          ? { intake: { ...(seen.intake as object), lastScheduledAt: FAR, firedThrough: FAR } }
          : {}),
      }));
      return { ...answer, observed, now: FAR };
    });
    await h.t.client.automations.uninstallFromHost({ id: id as never });
    await h.until(() => installRow(h, id)).toBeUndefined();
    expect(lies).toBeGreaterThan(0);
    expect(Number(plan(h, id)['last_scheduled_at'] ?? 0)).toBeLessThan(h.t.clock.now() + HOUR);
    await h.t.client.test.fakeModel.load({
      connectionId: h.t.model.providerId,
      script: { turns: [{ stream: [{ text: 'Here' }], finish: 'stop' }] },
    });
    await together(h, HOUR);
    await h
      .until(() => runsHere(h, id).filter(({ status }) => status !== 'skipped'))
      .toMatchObject([{ origin: 'local' }]);
  });

  it('L24b §4.8: a host that counts ahead for ever is asked a bounded number of times', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    let asked = 0;
    replaced(h, 'automations', 'reconcile', async (honest, input) => {
      asked += 1;
      const answer = (await honest(input)) as { observed: Seen[] };
      const { desired } = input as { desired: { generation: number }[] };
      const observed = answer.observed.map((seen, at) => ({
        ...seen,
        generationApplied: desired[at]!.generation + 1,
      }));
      return { ...answer, observed };
    });
    await ask(h, id);
    // Three new counts, and then it waits for the next link (R5435).
    await h.until(() => installRow(h, id)).toMatchObject({ last_error: 'host.install_stale' });
    await h.until(() => h.p.link().state).toBe('linked');
    expect(asked).toBeLessThanOrEqual(6);
  });
});
