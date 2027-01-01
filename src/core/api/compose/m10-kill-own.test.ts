import { describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createInProcessClient } from '../testing';
import { quiet, startedBy } from './m10-alone-fixture';
import { give, HOUR, onTheHour, optIn, pass, type Pair } from './m10-autonomy-fixture';
import { asking, questionsOf, signIn, taking } from './m10-computer-fixture';
import { calls as turnWith, homeOf, newId } from './m10-home-fixture';
import { notesServer } from './m10-home-mcp-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/**
 * A paired device may engage the kill switch of a host and cannot release it (L24b §5.18.1). Only a
 * person at the desktop does (§5.26).
 */

const TIME = { timeout: 90_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const engaged = (h: Pair) =>
  h.host.prepare('select kill_engaged from guardrail_state').pluck().get() === 1;
/** What `guardrails.engageKillSwitch` of a paired device does in the room of the host. */
const byDevice = (h: Pair) => createInProcessClient(h.p.host.core).guardrails.engageKillSwitch({});
const card = async (h: Pair) =>
  (await h.t.client.hosts.list({})).find(({ id }) => id === h.p.id)?.killSwitchOn;
const calls = (h: Pair, path: string) => h.linkCalls().filter((one) => one === path).length;
const release = (h: Pair) => h.t.client.guardrails.releaseKillSwitch({ confirm: true });
const START = 'hostlink.runs.start';

describe.skipIf(process.platform === 'win32')('the kill switch of a host itself', TIME, () => {
  it('R5430: engaged on the host while it is alone, it stays engaged when the desktop comes back', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    await h.load(Array.from({ length: 4 }, () => said('Quiet')));
    await h.away();
    await byDevice(h);
    await quiet(h, id, 2 * HOUR);
    h.t.clock.sleep(h.p.host.clock.now() - h.t.clock.now());
    await h.back();
    await h.until(() => h.linkCalls()).toContain('hostlink.automations.reconcile');
    // Nobody at the desktop released anything, and it shows what it found.
    expect(engaged(h)).toBe(true);
    expect(calls(h, 'hostlink.killSwitch')).toBe(0);
    expect(await card(h)).toBe(true);
    await h.away();
    await quiet(h, id, 2 * HOUR);
    expect(startedBy(h, id)).toHaveLength(0);
  });

  it('R5430: the release at the desktop ends it, though the switch of the desktop is off', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    await h.load(Array.from({ length: 4 }, () => said('Quiet')));
    await byDevice(h);
    // A linked host says so at once.
    await h.until(() => card(h)).toBe(true);
    await release(h);
    await h.until(() => engaged(h)).toBe(false);
    await h.until(() => card(h)).toBeUndefined();
    await onTheHour(h, id);
  });

  it('R5430: a release while the host is away is owed, and done with the next link', async () => {
    const h = await pair();
    await byDevice(h);
    await h.until(() => card(h)).toBe(true);
    await h.away();
    await release(h);
    const { owedOnHosts } = (await h.t.client.status.snapshot({})).guardrails;
    expect(owedOnHosts).toMatchObject([{ hostId: h.p.id, what: 'control', count: 1 }]);
    expect(engaged(h)).toBe(true);
    await h.back();
    expect(engaged(h)).toBe(false);
    expect(await card(h)).toBeUndefined();
  });

  it('R5430: the desktop engages and releases its own switch, and a host that had one goes with it', async () => {
    const h = await pair();
    await byDevice(h);
    await h.until(() => card(h)).toBe(true);
    await h.t.client.guardrails.engageKillSwitch({});
    await release(h);
    await h.until(() => engaged(h)).toBe(false);
  });

  it('R5431: a run that the switch of the host refuses is paused here, and not asked for again', async () => {
    const h = await pair();
    await h.load([said('Back at work')]);
    const conversationId = await h.talk();
    // The host says it with its refusal, before its stream does.
    await byDevice(h);
    const { runId } = await h.send(conversationId, 'Work');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'paused' });
    expect(await card(h)).toBe(true);
    const asked = calls(h, START);
    expect(asked).toBeLessThanOrEqual(1);
    h.t.clock.advance(20_000);
    await pass(h, 20_000, 10_000);
    const more = await h.talk('Another');
    const next = await h.send(more, 'New');
    await h.until(() => h.run(next.runId)).toMatchObject({ status: 'paused' });
    expect(calls(h, START)).toBe(asked);
    // It does not go on under the switch, whatever a person asks for.
    await expect(h.t.client.runs.resume({ runId })).rejects.toMatchObject({
      code: 'guardrail.killed',
    });
    expect(h.run(runId)).toMatchObject({ status: 'paused' });

    await release(h);
    await h.until(() => engaged(h)).toBe(false);
    // The release resumes nothing. The person does.
    expect(h.run(runId)).toMatchObject({ status: 'paused' });
    await h.t.client.runs.resume({ runId });
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
  });

  const sent = (h: Pair) =>
    h.t.db.prepare('select kill_switch_sent from host_sync where host_id = ?').pluck().get(h.p.id);

  it('R5616: a release whose answer was lost does not lift what a device engaged afterwards', async () => {
    const h = await pair();
    await h.t.client.guardrails.engageKillSwitch({});
    await h.until(() => sent(h)).toBe('engaged');
    // The host does what it is told, and the link breaks before the desktop hears of it.
    const { db } = h.p.host.core;
    const write = db.write.bind(db);
    const spy = vi.spyOn(db, 'write').mockImplementation(((work: never) => {
      const value: unknown = write(work);
      if (!engaged(h)) {
        spy.mockRestore();
        h.p.server.link.cut({ refuse: true });
      }
      return value;
    }) as typeof db.write);
    await release(h);
    await h.until(() => engaged(h)).toBe(false);
    await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
    expect(sent(h)).toBe('engaged');
    await byDevice(h);
    const before = calls(h, 'hostlink.killSwitch');
    await h.back();
    await h.until(() => sent(h)).toBe('off');
    // The old release was said again, and lifted nothing.
    expect(calls(h, 'hostlink.killSwitch')).toBe(before + 1);
    expect(engaged(h)).toBe(true);
    expect(await card(h)).toBe(true);
    await release(h);
    await h.until(() => engaged(h)).toBe(false);
    await h.until(() => card(h)).toBeUndefined();
  });

  it('R5616: a release that is owed lifts what the person knew of, also after a restart, and nothing later', async () => {
    const h = await pair();
    await byDevice(h);
    await h.until(() => card(h)).toBe(true);
    await h.away();
    await release(h);
    await h.t.restart();
    await h.back();
    await h.until(() => engaged(h)).toBe(false);
    expect(await card(h)).toBeUndefined();

    await byDevice(h);
    await h.until(() => card(h)).toBe(true);
    await h.away();
    await release(h);
    // It is engaged already, and this one counts all the same.
    await byDevice(h);
    await h.back();
    await h.until(() => sent(h)).toBe('off');
    expect(engaged(h)).toBe(true);
    expect(await card(h)).toBe(true);
    await release(h);
    await h.until(() => engaged(h)).toBe(false);
  });

  it('R5616: a device engages it while the desktop holds it, and the host says so at once', async () => {
    const h = await pair();
    await h.t.client.guardrails.engageKillSwitch({});
    await h.until(() => sent(h)).toBe('engaged');
    expect(await card(h)).toBeUndefined();
    await byDevice(h);
    await h.until(() => card(h)).toBe(true);
    await release(h);
    await h.until(() => engaged(h)).toBe(false);
    await h.until(() => card(h)).toBeUndefined();
  });

  const reasons = (h: Pair) =>
    homeOf(h).all('select state, resolution_reason as why from approvals');

  it('R5445: it takes the question for a call back, and a later yes calls nothing', async () => {
    const server = notesServer();
    const h = await pair({ writes: true, sends: true });
    await server.install();
    const { pending } = questionsOf(h);
    await h.load([turnWith(['notes__send', { text: 'Hi' }]), said('Done')]);
    await homeOf(h).starts();
    await h.until(() => pending()).toHaveLength(1);
    const approvalId = pending()[0]!.id as `apr_${string}`;
    await byDevice(h);
    await h.until(() => card(h)).toBe(true);
    await h.until(() => pending()).toEqual([]);
    expect(reasons(h)).toEqual([{ state: 'cancelled', why: 'kill_switch' }]);
    const yes = { approvalId, answer: 'allow-once' as const, clickAt: h.t.clock.now() };
    await expect(h.t.client.approvals.answer(yes)).rejects.toMatchObject({
      code: 'approval.already_resolved',
    });
    await pass(h, 5_000, 1_000);
    expect(homeOf(h).kept()).toMatchObject([{ outcome: 'denied' }]);
    expect(server.run).not.toHaveBeenCalled();
    // The desktop knew that nothing was called, so nobody is asked whether it happened.
    expect(reasons(h)).toHaveLength(1);
  });

  it('R5445: it takes the question for a value back, and nothing is sent', async () => {
    const h = await pair();
    const { ref } = await signIn(h);
    const { pending } = questionsOf(h);
    const sent = taking(h);
    const asked = await asking(h, ref);
    const reply = homeOf(h).raw.vault.requestFill(asked);
    await h.until(() => pending()).toHaveLength(1);
    await byDevice(h);
    await h.until(() => pending()).toEqual([]);
    expect(await reply).toEqual({ status: 'denied', code: 'guardrail.denied' });
    expect(reasons(h)).toEqual([{ state: 'cancelled', why: 'kill_switch' }]);
    // A host that goes on in spite of its switch gets no new question, and reads nothing.
    const again = homeOf(h).raw.vault.requestFill({ ...asked, callId: newId('stp') as never });
    await expect(again).rejects.toMatchObject({ code: 'guardrail.killed' });
    expect(pending()).toEqual([]);
    expect(sent).toEqual([]);
  });
});
