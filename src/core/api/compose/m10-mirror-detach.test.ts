import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createCommittedSpend } from '../../hosts';
import { KodaError } from '../../kernel';
import { lie, mirrorPair, replaced, said } from './m10-mirror-fixture';

/** What is left of a run whose host broke the rules, on both sides (L24b §4.5, §5.10). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

const MINUTE = 60_000;
/** The run here and its row, before the cut and after it. */
const BOTH = new Set(['running,accepted', 'cancelled,tombstoned']);
const USD = 1_000_000;
/** With $100 for a million tokens of an answer. */
const dollar = { input: 0, output: 10_000 };
const looks = (more: object = {}) => ({
  stream: [{ toolCall: { name: 'list_dir', args: { path: '.' } } }],
  ...{ finish: 'tool-calls', usage: dollar, ...more },
});
const slow = { ...said('Never'), delayMs: 1_000 * MINUTE };
const calls = (h: Pair, path: string) => h.linkCalls().filter((call) => call === path).length;
const stateOf = (h: Pair, runId: string) => h.hostRun(runId)?.['state'];
const spent = (h: Pair) =>
  Number(h.t.db.prepare('select coalesce(sum(cost_micro), 0) from usage_events').pluck().get());
const statusThere = (h: Pair, runId: string) =>
  h.host.prepare('select status from runs where id = ?').pluck().get(runId);
/** Its keys end at this time, as far as this desktop knows. */
const ends = (h: Pair, runId: string, at: number) =>
  h.t.db.prepare('update host_runs set credentials_expire_at = ? where run_id = ?').run(at, runId);

describe.skipIf(process.platform === 'win32')('a copy that was cut', { timeout: 60_000 }, () => {
  it('L24b AC 93: a page with a foreign id ends the run here, and the host is told to stop it', async () => {
    const h = await pair();
    h.t.db.prepare('update hosts set concurrency = 1').run();
    h.price(0, 100 * USD);
    await h.t.client.guardrails.setBudget({
      ...{ scope: 'run', limitMicroUsd: 5 * USD, basis: 'billable', agentId: h.agentId },
    });
    const { conversationId: local } = await h.t.chat('Local');
    await h.t.load([said('Mine')]);
    const mine = (await h.send(local, 'Here')).runId;
    await h.t.waitForRun(mine);
    const before = h.t.db.prepare('select * from runs where id = ?').get(mine);
    const own = spent(h);

    await h.load([
      looks(),
      looks({ delayMs: MINUTE / 6 }),
      looks({ delayMs: MINUTE / 6 }),
      slow,
      said('Next'),
      said('Again'),
    ]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Go');
    await h.until(() => spent(h) - own).toBe(USD);
    const { runId: next } = await h.send(await h.talk('Second'), 'Wait');
    expect(stateOf(h, next)).toBe('outbox');
    const committed = createCommittedSpend(h.t.core.db, () => ({
      ...{ billedMicro: 0, equivalentMicro: 0, tokens: 0 },
    }));
    expect(committed({ exceptRoot: next })).toBe(5 * USD);
    await expect(h.t.client.hosts.forget({ id: h.p.id })).rejects.toMatchObject({
      code: 'host.busy',
    });

    // The host refuses to stop anything at first, so what is owed can be seen.
    const seen: string[] = [];
    const { db } = h.t.core;
    const write = db.write.bind(db);
    db.write = ((fn: never) => {
      const value: unknown = write(fn);
      seen.push([h.run(runId)?.status, stateOf(h, runId)].join());
      return value;
    }) as typeof db.write;
    lie(h, 'sessions', 'events', (page: { events: { runId?: string; payload: object }[] }) => ({
      ...page,
      events: page.events.map((event) =>
        event.runId === runId ? { ...event, payload: { ...event.payload, runId: mine } } : event,
      ),
    }));
    replaced(h, 'runs', 'control', (honest, input) => {
      if ((input as { action: string }).action === 'stop') throw new KodaError('host.busy');
      return honest(input);
    });
    replaced(h, 'sessions', 'close', () => {
      throw new KodaError('host.busy');
    });
    const sent = calls(h, 'hostlink.runs.credentials');
    h.p.host.clock.advance(MINUTE / 6);
    await h.until(() => h.mirror(conversationId).sync_state).toBe('detached');
    db.write = write;
    expect(h.run(runId)).toMatchObject({ status: 'cancelled', error_code: 'host.mirror_invalid' });
    // Nobody ever saw one without the other.
    expect(seen).toContain('cancelled,tombstoned');
    expect(seen.filter((pair) => !BOTH.has(pair))).toEqual([]);
    expect(h.t.db.prepare('select * from runs where id = ?').get(mine)).toEqual(before);
    // Its place is free, and nothing is set aside for it.
    expect(committed({ exceptRoot: next })).toBe(0);
    await h.until(() => stateOf(h, next)).not.toBe('outbox');

    // It works on there. That costs money, and it gets no new keys for it.
    ends(h, runId, h.t.clock.now() + 6 * MINUTE);
    await h
      .until(() => {
        h.p.host.clock.advance(1_000);
        return spent(h) - own;
      })
      .toBeGreaterThanOrEqual(3 * USD);
    h.t.clock.advance(2 * MINUTE);
    await h.away();
    await h.back();
    await h.until(() => stateOf(h, runId)).toBe('ended');
    await h.until(() => statusThere(h, runId)).toBe('cancelled');
    await h.until(() => h.run(next)).toMatchObject({ status: 'completed' });
    // Those of the other run, once.
    expect(calls(h, 'hostlink.runs.credentials') - sent).toBe(1);

    await h.t.client.hosts.reattachMirror({ conversationId });
    await h.ask(conversationId, 'After');
    expect(
      h.host.prepare("select count(*) from runs where ended_at is null and id <> ''").pluck().get(),
    ).toBe(0);
    expect((await h.t.client.hosts.forget({ id: h.p.id })).value).toBeDefined();
  });

  it('L24b §5.10: keys that end soon are sent again, and every new link says all of them once', async () => {
    const h = await pair();
    await h.load([slow, said('Beside it')]);
    const { runId } = await h.send(await h.talk(), 'Go');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'running' });
    const sent = calls(h, 'hostlink.runs.credentials');
    const more = () => calls(h, 'hostlink.runs.credentials') - sent;
    await h.away();
    await h.back();
    // The Core of the host may be another one than before (R4990).
    expect(more()).toBeGreaterThan(0);
    ends(h, runId, h.t.clock.now() + 60 * MINUTE);
    // The keys of the next run are when this desktop looks at what ends.
    await h.ask(await h.talk('Beside it'), 'And you?');
    expect(more()).toBe(2);
    h.t.clock.advance(54 * MINUTE);
    expect(more()).toBe(2);
    h.t.clock.advance(MINUTE);
    await h.until(more).toBe(3);

    // They end while nobody can send new ones.
    ends(h, runId, h.t.clock.now() + 6 * MINUTE);
    await h.away();
    h.t.clock.advance(7 * MINUTE);
    expect(more()).toBe(3);
    await h.back();
    await h.until(more).toBe(4);

    // Nothing for a run that somebody stopped.
    ends(h, runId, h.t.clock.now() + 6 * MINUTE);
    await h.away();
    await h.t.client.runs.stop({ runId });
    h.t.clock.advance(7 * MINUTE);
    await h.back();
    await h.until(() => h.run(runId)).toMatchObject({ status: 'cancelled' });
    expect(more()).toBe(4);
  });

  it('L24b AC 93: another database on the host leaves nothing to stop there', async () => {
    const h = await pair();
    await h.load([slow]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Go');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'running' });
    const before = h.p.starts().length;
    h.p.kill();
    const data = join(h.p.space, 'data');
    for (const name of readdirSync(data))
      if (name !== 'link.key') rmSync(join(data, name), { recursive: true });
    await h.until(() => h.p.starts().length).toBe(before + 1);
    await h.until(() => h.p.link().state).toBe('linked');
    await h.p.cores().current(h.p.id)!.ready;
    expect(h.mirror(conversationId).sync_state).toBe('detached');
    expect(h.run(runId)).toMatchObject({ status: 'cancelled', error_code: 'host.mirror_invalid' });
    expect(stateOf(h, runId)).toBe('ended');
    expect(calls(h, 'hostlink.runs.control')).toBe(0);
  });
});
