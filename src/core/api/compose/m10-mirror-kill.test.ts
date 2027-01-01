import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';
import type { CoreOverrides } from './types';

/** What stops the work of a host at once, and what stops it when nobody comes back (L24b §5.26). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

const HOUR = 3_600_000;
const slow = (text: string) => ({ ...said(text), delayMs: 100 * HOUR });
const sent = (h: Pair) =>
  h.t.db.prepare('select kill_switch_sent from host_sync').pluck().get() as string | null;
const statusThere = (h: Pair, runId: string) =>
  h.host.prepare('select status from runs where id = ?').pluck().get(runId);
/** The calls of the newest link. */
const newest = (h: Pair) => {
  const calls = h.linkCalls();
  return calls.slice(calls.lastIndexOf('hostlink.hello'));
};
async function working(h: Pair, turns = [slow('Never'), said('Back at work')]) {
  await h.load(turns);
  const conversationId = await h.talk();
  const { runId } = await h.send(conversationId, 'Work');
  await h.until(() => h.run(runId)).toMatchObject({ status: 'running' });
  // What stops it before it asks its model leaves the first turn for later.
  await h.until(async () => (await h.calls()).length).toBeGreaterThan(0);
  return { conversationId, runId };
}

describe.skipIf(process.platform === 'win32')('stopping a host', { timeout: 60_000 }, () => {
  it('L24b AC 45: the kill switch pauses the runs of a linked host at once and refuses new ones', async () => {
    const h = await pair();
    const { runId } = await working(h);
    const { guardrails, runs } = h.t.client;
    const at = h.p.host.clock.now();
    await guardrails.engageKillSwitch({});
    await expect.poll(() => statusThere(h, runId)).toBe('paused');
    expect(h.p.host.clock.now() - at).toBeLessThan(1_000);
    // The answer of the host may come a moment after its runs have stopped.
    await expect.poll(() => sent(h)).toBe('engaged');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'paused' });
    await expect(runs.resume({ runId })).rejects.toMatchObject({ code: 'guardrail.killed' });

    // A new one stays here, whatever the engine of this desktop thinks of it.
    const before = h.linkCalls().filter((path) => path === 'hostlink.runs.start').length;
    await h.talk('Another').then((id) => h.send(id, 'New').catch(() => undefined));
    await h
      .until(() => h.linkCalls().filter((path) => path === 'hostlink.runs.start').length)
      .toBe(before);

    // The end of the kill switch resumes nothing. The person does.
    await guardrails.releaseKillSwitch({ confirm: true });
    await expect.poll(() => sent(h)).toBe('off');
    await h.until(() => statusThere(h, runId)).toBe('paused');
    await runs.resume({ runId });
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
  });

  it('L24b AC 45: engaged without the link, it is the first call after hello', async () => {
    const h = await pair();
    const { runId } = await working(h);
    await h.away();
    await h.t.client.guardrails.engageKillSwitch({});
    expect(statusThere(h, runId)).toBe('running');
    expect(sent(h)).toBeNull();
    await h.back();
    expect(newest(h).slice(0, 2)).toEqual(['hostlink.hello', 'hostlink.killSwitch']);
    expect(statusThere(h, runId)).toBe('paused');

    // A Core of the host that starts again still has it, and is not told twice.
    await h.away();
    await h.back();
    expect(newest(h)).not.toContain('hostlink.killSwitch');
    await h.away();
    await h.t.client.guardrails.releaseKillSwitch({ confirm: true });
    await h.back();
    expect(newest(h).slice(0, 2)).toEqual(['hostlink.hello', 'hostlink.killSwitch']);
    expect(statusThere(h, runId)).toBe('paused');
  });

  it('L24b §5.26: a host that starts again keeps it, and one that lost it is told again', async () => {
    const h = await pair();
    const { runId } = await working(h);
    await h.t.client.guardrails.engageKillSwitch({});
    await h.until(() => h.run(runId)).toMatchObject({ status: 'paused' });
    const again = async () => {
      const links = h.p.starts().length;
      h.p.kill();
      await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
      await h.until(() => h.p.starts().length).toBe(links + 1);
      await h.until(() => h.p.link().state).toBe('linked');
      await h.p.cores().current(h.p.id)!.ready;
    };
    await again();
    expect(newest(h)).not.toContain('hostlink.killSwitch');
    h.host.prepare('update guardrail_state set kill_engaged = 0').run();
    await again();
    expect(newest(h).slice(0, 2)).toEqual(['hostlink.hello', 'hostlink.killSwitch']);
    expect(statusThere(h, runId)).toBe('paused');
  });

  it('L24b AC 45: a host that nobody reaches for too long pauses its runs until a person resumes them', async () => {
    const h = await pair();
    const { runId } = await working(h);
    await h.away();
    const { clock } = h.p.host;
    clock.advance(23 * HOUR);
    expect(statusThere(h, runId)).toBe('running');
    clock.advance(HOUR);
    await expect.poll(() => statusThere(h, runId)).toBe('paused');
    let paused: string[] = [];
    h.p.cores().step({
      ...{ number: 11, name: 'what the host said' },
      run: (_, hello) => Promise.resolve(void (paused = hello.offlinePausedRunIds)),
    });
    await h.back();
    expect(paused).toEqual([runId]);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'paused' });
    expect(statusThere(h, runId)).toBe('paused');
    await h.t.client.runs.resume({ runId });
    // It has worked for a day, so the next thing it does is to ask for more time.
    await h.until(() => h.run(runId)).toMatchObject({ status: 'waiting_approval' });
  });

  it('L24b §5.26: the offline limit leaves the runs of an installed automation at work', async () => {
    const h = await pair();
    const { runId } = await working(h);
    await h.away();
    h.host
      .prepare("update link_runs set kind = 'autonomous', install_id = 'ins_1' where run_id = ?")
      .run(runId);
    h.p.host.clock.advance(25 * HOUR);
    expect(statusThere(h, runId)).toBe('running');
  });

  it('L24b AC 107: on a frozen link the kill switch stops every run of the host', async () => {
    const says: NonNullable<CoreOverrides['speaks']> = {};
    let made = 0;
    // The Core that takes over is the one of the desktop.
    const h = await pair({
      host: () => ({ overrides: { speaks: (made += 1) === 1 ? says : {} } }),
    });
    const { runId } = await working(h);
    const first = h.p.host.sink;
    await h.away();
    says.contractVersion = '99.0.0';
    h.p.server.link.restore();
    await h.t.client.hosts.connect({ id: h.p.id });
    await h.until(() => h.p.link().state).toBe('frozen');
    expect(statusThere(h, runId)).toBe('running');
    await h.t.client.guardrails.engageKillSwitch({});
    // Its Core is stopped the only way that works with any version, and that stays owed.
    const heard = () =>
      first.records.filter(({ msg }) => msg === 'link call').map(({ procedure }) => procedure);
    await expect.poll(heard).toContain('system.v1.stopRuns');
    expect(heard()).not.toContain('hostlink.killSwitch');
    // Nothing works there now, so the version of this desktop takes over, and hears of it first.
    await h
      .until(() => {
        h.t.clock.advance(1_000);
        return sent(h);
      })
      .toBe('engaged');
    expect(made).toBe(2);
    expect(statusThere(h, runId)).toBe('cancelled');
    expect(newest(h).slice(0, 2)).toEqual(['hostlink.hello', 'hostlink.killSwitch']);
  });
});
