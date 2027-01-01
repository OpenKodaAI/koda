import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createEnvelopeSpend } from '../../hosts';
import { DAY, fire, firedBy, give, HOUR, optIn, pass, type Pair } from './m10-autonomy-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** L24b §5.33.7: this desktop and its hosts never pass a budget together. */

const TIME = { timeout: 100_000 };
const USD = 1_000_000;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const costs = (dollars: number) => said('Big', { usage: { input: 1, output: dollars * 200_000 } });
const alone = (h: Pair) =>
  Number(
    h.host
      .prepare(
        `select coalesce(sum(u.billed_micro), 0) from usage_events u
           join link_runs l on l.run_id = u.root_run_id where l.kind = 'autonomous'`,
      )
      .pluck()
      .get(),
  );
const month = async (h: Pair) =>
  (await h.t.client.hosts.autonomyStatus({ id: h.p.id })).envelope?.workspaceMonthMicroUsd;

/** A month of 20 dollars, of which this desktop has used 16. */
async function used() {
  const h = await pair();
  h.price(0, 5 * USD);
  await h.t.client.guardrails.setBudget({
    ...{ scope: 'workspace-month', limitMicroUsd: 20 * USD, basis: 'billable' },
  });
  await h.load([4, 4, 4, 4].map(costs));
  const conversationId = await h.talk();
  for (let at = 0; at < 4; at += 1) await h.ask(conversationId, 'Go on');
  const spent = h.t.db.prepare('select coalesce(sum(cost_micro), 0) from usage_events').pluck();
  await h.until(() => Number(spent.get())).toBe(16 * USD);
  await optIn(h, { envelopePct: 50, maxOfflineDays: 90, orphanDays: 90 });
  return { h, ...(await give(h)) };
}

describe.skipIf(process.platform === 'win32')('what is left of a budget', TIME, () => {
  it('R5436: a host gets no more than the month has left, and the next month its whole share', async () => {
    const { h, id } = await used();
    expect(await month(h)).toBe(4 * USD);
    const rest = () =>
      createEnvelopeSpend(h.t.core.db)({ limitMicroUsd: 20 * USD, since: 0, basis: 'billable' });
    expect(rest()).toBe(4 * USD);
    await h.load(Array.from({ length: 12 }, () => costs(1)));
    await h.away();
    await fire(h, id, 4);
    await pass(h, HOUR);
    expect(16 * USD + alone(h)).toBeLessThanOrEqual(20 * USD);
    expect(alone(h)).toBeGreaterThan(0);
    await h
      .until(() => firedBy(h, id).at(-1))
      .toMatchObject({ run: 'held', hold_reason: 'budget' });
    // Nobody comes for a month. The limit of the new one is another one.
    const before = alone(h);
    h.p.host.clock.sleep(31 * DAY);
    h.t.clock.sleep(31 * DAY);
    expect(rest()).toBe(4 * USD);
    expect(
      createEnvelopeSpend(h.t.core.db)({
        ...{ limitMicroUsd: 20 * USD, basis: 'billable', since: h.t.clock.now() },
      }),
    ).toBe(10 * USD);
    await h.p.host.clock.advance(HOUR);
    await h.until(() => alone(h)).toBeGreaterThan(before);
  });

  it('R5437: a lower limit counts what the host was told until it hears of less', async () => {
    const h = await pair();
    const set = (dollars: number) =>
      h.t.client.guardrails.setBudget({
        ...{ scope: 'workspace-month', limitMicroUsd: dollars * USD, basis: 'billable' },
      });
    await set(20);
    await optIn(h, { envelopePct: 50 });
    await give(h);
    const rest = (dollars: number) =>
      createEnvelopeSpend(h.t.core.db)({ limitMicroUsd: dollars * USD, since: 0 });
    await h.until(() => rest(20)).toBe(10 * USD);
    await h.away();
    await set(4);
    expect(rest(4)).toBe(10 * USD);
    await h.back();
    await h.until(() => rest(4)).toBe(2 * USD);
  });
});

it.skipIf(process.platform === 'win32')(
  'R5437: the shares of all hosts are not more than everything',
  TIME,
  async () => {
    const h = await pair();
    const { hosts } = h.t.client;
    const { value: other } = await hosts.create({ host: { name: 'other', address: 'other.test' } });
    h.t.db
      .prepare(
        "update hosts set mode = 'remote-core', autonomy = 'on', autonomy_ack_version = 1, autonomy_envelope_pct = 70 where id = ?",
      )
      .run(other.id);
    expect(await hosts.autonomyStatus({ id: h.p.id })).toMatchObject({ shareLeftPct: 30 });
    const set = (envelopePct: number) =>
      hosts.setAutonomy({ id: h.p.id, enabled: true, ackVersion: 1, envelopePct });
    await expect(set(31)).rejects.toMatchObject({
      code: 'rpc.invalid_input',
      data: { message: { params: { field: 'envelopePct', max: 30 } } },
    });
    await set(30);
    // What holds already is not asked again.
    h.t.db.prepare('update hosts set autonomy_envelope_pct = 80 where id = ?').run(other.id);
    await hosts.setAutonomy({ id: h.p.id, enabled: true, maxOfflineDays: 9 });
    await expect(set(40)).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  },
);
