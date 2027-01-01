import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  automation,
  fire,
  firedBy,
  HOUR,
  install,
  installRow,
  optIn,
  type Pair,
  runsHere,
  together,
} from './m10-autonomy-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What M7 showed with a host made of lines, with a real one (L18 §5.13; M10 breakdown §4.5). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const align = (h: Pair) => h.t.clock.advance(h.p.host.clock.now() - h.t.clock.now());
const local = (h: Pair, id: string) =>
  h.t.db
    .prepare(
      `select status, skip_reason, cause, missed_count, trigger_ref, scheduled_at from automation_runs
        where automation_id = ? and origin = 'local' order by rowid`,
    )
    .all(id) as Record<string, unknown>[];

describe.skipIf(process.platform === 'win32')('an automation on a real host', TIME, () => {
  it('L18 AC 38: three hours alone are three runs here, each told once in its conversation', async () => {
    const h = await pair();
    await optIn(h);
    await h.load(Array.from({ length: 5 }, () => said('Done')));
    const { automations, conversations } = h.t.client;
    const { value: dm } = await conversations.create({ kind: 'dm', agentIds: [h.agentId] });
    const destination = { kind: 'conversation', label: '', conversationId: dm.id } as const;
    const id = await automation(h, { destination });
    await install(h, id);
    await h.away();
    await fire(h, id, 3);
    align(h);
    expect(runsHere(h, id)).toEqual([]);
    await expect(automations.runNow({ id: id as never })).rejects.toMatchObject({
      code: 'host.offline',
    });
    const notes = () =>
      h.t.db
        .prepare(
          "select notice ->> '$.params.host' from messages where notice ->> '$.key' = 'automations.ran_on_host'",
        )
        .pluck()
        .all();
    const three = Array.from({ length: 3 }, () => ({ origin: 'host', status: 'success' }));
    await h.back();
    await h.until(() => runsHere(h, id)).toMatchObject(three);
    await h.until(() => notes().length).toBe(3);
    expect(new Set(notes()).size).toBe(1);

    await h.away();
    await h.back();
    await h.until(() => h.p.link().state).toBe('linked');
    const { value } = await automations.runNow({ id: id as never });
    await h.until(() => runsHere(h, id)).toHaveLength(4);
    await h
      .until(() => runsHere(h, id).at(-1))
      .toMatchObject({ id: value.runId, origin: 'host', status: 'success' });
    await h.until(() => notes().length).toBe(4);
  });

  it('L18 AC 40: "Take over now" makes up no hour that the host may have had', async () => {
    const h = await pair();
    await optIn(h);
    await h.load(Array.from({ length: 5 }, () => said('Done')));
    const id = await automation(h, {
      trigger: {
        ...{ kind: 'schedule', cron: '0 * * * *', tz: 'UTC' },
        ...{ missed: 'catch-up', catchUpMax: 3 },
      },
    });
    await install(h, id);
    await h.away();
    await fire(h, id, 3);
    align(h);
    await h.t.client.hosts.takeOverAutomation({ automationId: id as never, ack: true });
    await h.t.restart();
    const skipped = {
      ...{ status: 'skipped', skip_reason: 'missed', missed_count: 3 },
      trigger_ref: expect.stringMatching(/^takeover:\d+$/) as unknown,
    };
    expect(local(h, id)).toMatchObject([skipped]);
    await together(h, HOUR);
    await h.until(() => local(h, id)).toHaveLength(2);
    await h.back();
    await h
      .until(() => runsHere(h, id).filter(({ origin }) => origin === 'host'))
      .toHaveLength(firedBy(h, id).length);
    expect(local(h, id)).toHaveLength(2);
    await h.until(() => installRow(h, id)).toBeUndefined();
  });

  it('L18 AC 70: one that comes back five hours late runs once and says how many it left out', async () => {
    const h = await pair();
    await optIn(h);
    await h.load([said('Done')]);
    await h.t.client.test.fakeModel.load({
      connectionId: h.t.model.providerId,
      script: { turns: [said('Here')] },
    });
    const id = await automation(h);
    await install(h, id);
    await fire(h, id, 1);
    align(h);
    await h.until(() => runsHere(h, id)).toMatchObject([{ origin: 'host', status: 'success' }]);
    // The host stands still, and only this computer goes on.
    await h.away();
    await h.t.client.automations.uninstallFromHost({ id: id as never });
    for (let at = 0; at < 11; at += 1) h.t.clock.advance(HOUR / 2);
    expect(local(h, id)).toEqual([]);
    await h.back();
    await h.until(() => local(h, id)).toHaveLength(2);
    expect(local(h, id)).toMatchObject([
      { status: 'skipped', missed_count: 4 },
      { cause: 'catch-up' },
    ]);
  });
});
