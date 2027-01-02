import { afterAll, describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, sessionCores, started, type SessionCore } from './m9-session-fixture';

/** The computer sessions of the composed Core, on real runs, approvals, pictures and routes. */

const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

const PHONE = 'device:dev_01JF0000000000000000000000';
const code = (value: string) => ({ code: value });

const click = (t: SessionCore, id: string, at = { x: 100, y: 100 }) =>
  t.drive(
    t.computer.sessions.act(id, {
      class: 'pointer',
      name: 'left_click',
      params: at,
      run: (step) => step.input.click(step.point(at), 'left', 1),
    }),
  );

const events = (t: SessionCore, runId: string, type: string) =>
  t.core.db.conn
    .prepare<[string, string], { payload: string }>(
      'SELECT payload FROM session_events WHERE run_id = ? AND type = ? ORDER BY seq',
    )
    .all(runId, type)
    .map(({ payload }) => JSON.parse(payload) as Record<string, unknown>);

describe('the start of a desktop session', () => {
  it('L23 AC 3: asks in full-access mode, and no paired device can answer', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1, 'full-access');
    if (!actor) throw new Error('no run');
    const opening = t.desktop(actor);
    const question = await t.question();
    expect(question).toMatchObject({
      kind: 'tool',
      runId: actor.runId,
      answerableBy: 'local-desktop',
    });
    expect(JSON.stringify(question.details)).toContain('computer.desktop.start_warning');
    expect(t.status(actor.runId)?.status).toBe('waiting_approval');
    expect(t.computer.sessions.live()).toMatchObject([{ state: 'awaiting_approval' }]);
    for (const answer of ['allow-once', 'deny'] as const)
      await expect(
        t.as(PHONE).approvals.answer({ approvalId: question.id, answer }),
      ).rejects.toMatchObject(code('approval.forbidden_principal'));
    // "Always allow" is no answer to it either.
    await expect(
      t.client.approvals.answer({ approvalId: question.id, answer: 'always-allow', clickAt: 1 }),
    ).rejects.toMatchObject(code('approval.always_not_offered'));
    expect(t.desk.inputs()).toEqual([]);

    await t.client.approvals.answer({ approvalId: question.id, answer: 'allow-once', clickAt: 1 });
    const session = await t.drive(opening);
    expect(session).toMatchObject({ kind: 'desktop', state: 'active' });
    expect(t.status(actor.runId)?.status).toBe('running');
    expect(t.computer.controlling()).toBe(true);
    const { live, desktop } = await t.client.computer.status({});
    expect(live).toMatchObject([{ id: session.id }]);
    expect(desktop).toMatchObject({
      enabled: true,
      platformSupport: 'native',
      hotkeyRegistered: true,
    });
    expect((await t.client.system.activity({})).activeComputerUse).toBe(true);
  });

  it('a denied start ends the session, and the run goes on', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const opening = t.desktop(actor).catch((error: unknown) => error);
    const { id } = await t.question();
    await t.client.approvals.answer({ approvalId: id, answer: 'deny', clickAt: 1 });
    expect(await t.drive(opening)).toBeInstanceOf(Error);
    expect(t.status(actor.runId)?.status).toBe('running');
    expect((await t.client.computer.sessions.list({})).items).toMatchObject([
      { state: 'ended', endReason: 'stopped_by_user' },
    ]);
  });

  it('a stop of the run closes the open question', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const stop = new AbortController();
    const opening = t.desktop(actor, stop.signal).catch((error: unknown) => error);
    await t.question();
    stop.abort();
    expect(await t.drive(opening)).toBeInstanceOf(Error);
    expect((await t.client.approvals.list({ state: 'pending' })).items).toEqual([]);
    expect(t.computer.sessions.live()).toEqual([]);
  });
});

describe('two runs and one screen', () => {
  it('L23 AC 13: the others are held computer-busy, and each end releases exactly the next', async () => {
    const t = await sessionCore();
    const [first, second, third] = await t.runs(3);
    if (!first || !second || !third) throw new Error('no runs');
    const session = await started(t, first);
    const later = [second, third].map((actor) => {
      const work = t.desktop(actor);
      work.catch(() => undefined);
      return work;
    });
    const busy = { status: 'held', hold_reason: 'computer-busy' };
    await vi.waitFor(() => {
      expect(t.status(second.runId)).toEqual(busy);
      expect(t.status(third.runId)).toEqual(busy);
    }, POLL);

    await t.drive(t.computer.sessions.end(session.id, 'completed'));
    const question = await t.question();
    expect(question.runId).toBe(second.runId);
    expect(t.status(third.runId)).toEqual(busy);
    await t.client.approvals.answer({ approvalId: question.id, answer: 'allow-once', clickAt: 1 });
    const next = await t.drive(later[0] ?? Promise.reject(new Error('no run')));
    expect(next.runId).toBe(second.runId);
    expect(t.status(third.runId)).toEqual(busy);
  });

  it('a run that was woken and stopped passes the place on', async () => {
    const t = await sessionCore();
    const [first, second, third] = await t.runs(3);
    if (!first || !second || !third) throw new Error('no runs');
    const session = await started(t, first);
    for (const actor of [second, third]) t.desktop(actor).catch(() => undefined);
    await vi.waitFor(() => expect(t.status(third.runId)?.status).toBe('held'), POLL);
    await t.client.runs.stop({ runId: second.runId });
    await t.drive(t.computer.sessions.end(session.id, 'completed'));
    expect((await t.question()).runId).toBe(third.runId);
  });

  it('L23 §5.7: checks that fail wake exactly one of the runs that met them', async () => {
    const t = await sessionCore();
    const [first, second, third] = await t.runs(3);
    if (!first || !second || !third) throw new Error('no runs');
    // The system takes a moment to say that the screen permission is not granted.
    const answers: (() => void)[] = [];
    t.desk.platform.permissions = async () => {
      await new Promise<void>((resolve) => answers.push(resolve));
      return { screen: 'denied', accessibility: 'granted' };
    };
    const missing = code('computer.permission_missing');
    const one = t.desktop(first).catch((error: unknown) => error);
    const busy = { status: 'held', hold_reason: 'computer-busy' };
    const [two, three] = await Promise.all(
      [second, third].map(async (actor) => {
        const work = t.desktop(actor).catch((error: unknown) => error);
        await vi.waitFor(() => expect(t.status(actor.runId)).toEqual(busy), POLL);
        return { work };
      }),
    );
    // Each of them gets the answer of the system for itself, one after the other.
    answers[0]?.();
    expect(await one).toMatchObject(missing);
    await t.drive(vi.waitFor(() => expect(answers).toHaveLength(2), POLL));
    expect(t.status(second.runId)?.status).toBe('running');
    expect(t.status(third.runId)).toEqual(busy);
    answers[1]?.();
    expect(await two?.work).toMatchObject(missing);
    await t.drive(vi.waitFor(() => expect(answers).toHaveLength(3), POLL));
    answers[2]?.();
    expect(await three?.work).toMatchObject(missing);
    expect((await t.client.computer.sessions.list({})).items).toEqual([]);
  });
});

describe('stops', () => {
  it('L23 AC 40: computer.stop of a paired device ends a live desktop session', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const { id } = await started(t, actor);
    // Only the person at this computer can let it go on, but anyone paired can stop it.
    await expect(t.as(PHONE).computer.resume({ computerSessionId: id })).rejects.toMatchObject(
      code('rpc.forbidden'),
    );
    const stopped = await t.drive(t.as(PHONE).computer.stop({ computerSessionId: id }));
    expect(stopped.value).toEqual({ stopped: 1 });
    expect(t.computer.sessions.get(id)).toMatchObject({
      state: 'ended',
      endReason: 'stopped_by_user',
    });
    await expect(click(t, id)).rejects.toMatchObject(code('computer.ended'));
    expect(t.desk.inputs()).toEqual([]);
    const again = await t.as(PHONE).computer.stop({ computerSessionId: id });
    expect(again.value).toEqual({ stopped: 0 });
  });

  it('the hotkey of main ends every session with its own reason', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const { id } = await started(t, actor);
    expect(await t.drive(t.core.hostCall('computer.stopped', { by: 'hotkey' }))).toEqual({
      stopped: 1,
    });
    expect(t.computer.sessions.get(id)?.endReason).toBe('hotkey');
  });

  it('the kill switch and the end of the run end it too', async () => {
    const t = await sessionCore();
    const [first, second] = await t.runs(2);
    if (!first || !second) throw new Error('no runs');
    const { id } = await started(t, first);
    await t.client.runs.stop({ runId: first.runId });
    await t.drive(vi.waitFor(() => expect(t.computer.controlling()).toBe(false), POLL));
    expect(t.computer.sessions.get(id)?.endReason).toBe('run_ended');
    const other = await started(t, second);
    await t.client.guardrails.engageKillSwitch({});
    await t.drive(vi.waitFor(() => expect(t.computer.controlling()).toBe(false), POLL));
    expect(t.computer.sessions.get(other.id)?.state).toBe('ended');
  });
});

describe('questions and pauses of the run', () => {
  it('a question about an action holds the session until the answer', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const { id } = await started(t, actor);
    const approvalId = t.ask(actor.runId);
    expect(t.computer.sessions.get(id)?.state).toBe('awaiting_approval');
    expect(t.desk.named('computer.approvalPanel.show')).toHaveLength(1);
    // The person moves the mouse to the question and answers it. That is no interruption.
    t.desk.person(400);
    await t.client.approvals.answer({ approvalId, answer: 'allow-once', clickAt: 1 });
    expect(t.computer.sessions.get(id)?.state).toBe('active');
    await click(t, id);
    expect(t.desk.inputs()).toHaveLength(1);
  });

  it('L23 §4.1: the screens change while the question waits, so the allowed click does not start', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const { id } = await started(t, actor);
    const approvalId = t.ask(actor.runId);
    // A mode of the same shape: main still answers a capture in the old size.
    const [old] = t.desk.facts.displays;
    if (!old) throw new Error('no display');
    t.desk.facts.displays = [{ ...old, widthPx: 1680, heightPx: 1050, scale: 1 }];
    t.desk.changeDisplays();
    expect(t.computer.sessions.get(id)?.state).toBe('awaiting_approval');

    await t.client.approvals.answer({ approvalId, answer: 'allow-once', clickAt: t.clock.now() });
    const allowed = click(t, id).catch((error: unknown) => error);
    await vi.waitFor(
      () => expect(t.computer.sessions.get(id)?.pausedBy).toBe('display_changed'),
      POLL,
    );
    await t.drive(t.client.computer.resume({ computerSessionId: id }));
    expect(await allowed).toMatchObject(code('computer.paused'));
    expect(t.desk.inputs()).toEqual([]);
    // The next one uses the screen that is there now.
    await click(t, id);
    expect(t.desk.inputs().map(({ args: [at] }) => at)).toEqual([{ x: 124, y: 124 }]);
  });

  it('a paused run does not keep the screen', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const { id } = await started(t, actor);
    t.core.db.write((tx) => {
      tx.conn.prepare("UPDATE runs SET status = 'paused' WHERE id = ?").run(actor.runId);
      t.core.feed.append(tx, [{ topic: 'conversations', entityId: 'x', op: 'upsert' }]);
    });
    await t.drive(vi.waitFor(() => expect(t.computer.controlling()).toBe(false), POLL));
    expect(t.computer.sessions.get(id)?.endReason).toBe('run_ended');
  });
});

describe('what the screen showed', () => {
  it('L23 AC 34: taints the run for its other tools, and not its own next click', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1, 'auto-edit');
    if (!actor) throw new Error('no run');
    // The first count of the files of an agent comes with a timer. This test has nothing to count.
    t.core.db.write((tx) => tx.conn.exec('UPDATE agents SET storage_limit_bytes = NULL'));
    const send = () =>
      t.client.guardrails.explain({
        sessionId: actor.sessionId,
        toolName: 'fixture_send_slow',
        args: { to: 'ops' },
      });
    expect((await send()).reasons).not.toContain('tainted_sensitive');
    const { id } = await started(t, actor);
    await t.drive(
      t.computer.sessions.act(id, {
        class: 'observe',
        name: 'screenshot',
        params: {},
        run: (step) => step.picture(),
      }),
    );
    expect(await send()).toMatchObject({ decision: 'ask' });
    expect((await send()).reasons).toContain('tainted_sensitive');
    // Full access and a person there: the words of the menu hold for a send too (L09 R5841). On a
    // computer without a sandbox for the Core of a test the person accepted that first (L09 §5.10).
    await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
    const conversationId = t.core.db.conn
      .prepare('SELECT conversation_id FROM runs WHERE id = ?')
      .pluck()
      .get(actor.runId) as `cnv_${string}`;
    await t.client.conversations.update({ id: conversationId, permissionMode: 'full-access' });
    expect((await send()).reasons).not.toContain('tainted_sensitive');
    const facts = () =>
      t.computer.facts.facts({ runId: actor.runId, kind: 'desktop', class: 'pointer' });
    expect(facts()).toMatchObject({
      computerOwnObservationOnly: true,
      askEveryAction: false,
      granted: false,
      grantOffered: true,
    });
    t.computer.facts.grant(id, { class: 'pointer' });
    expect(facts().granted).toBe(true);
  });
});

describe('pictures', () => {
  it('L23 AC 14: a picture is in the blob store until the retention ends, and the event stays', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const { id } = await started(t, actor);
    await click(t, id);
    await click(t, id, { x: 200, y: 200 });
    const before = events(t, actor.runId, 'computer.action');
    const frames = async () =>
      (await t.client.computer.sessions.frames({ computerSessionId: id })).items;
    const items = await frames();
    expect(items.map(({ n, result, hadPicture }) => [n, result, hadPicture])).toEqual([
      [1, 'ok', true],
      [2, 'ok', true],
    ]);
    for (const { frame } of items) {
      expect(frame).toMatch(/^blb_/);
      expect(t.row('SELECT 1 FROM blobs WHERE id = ?', frame ?? '')).toBeDefined();
    }
    await t.drive(t.computer.sessions.end(id, 'completed'));
    await t.client.settings.set({ key: 'computer.frames.retentionDays', value: 1 });
    t.clock.advance(3 * 24 * 3_600_000);
    await vi.waitFor(async () => {
      expect((await frames()).map(({ frame }) => frame)).toEqual([null, null]);
    }, POLL);
    // It had one, which is something else than an action without a picture.
    expect((await frames()).map(({ hadPicture }) => hadPicture)).toEqual([true, true]);
    expect(events(t, actor.runId, 'computer.action')).toEqual(before);
  });

  it('L23 §3.1: the actions of a session have the one that the person denied, without a picture', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const { id } = await started(t, actor);
    await click(t, id);
    t.computer.sessions.denied(id, { class: 'keyboard', name: 'type', params: { characters: 12 } });
    const { items } = await t.client.computer.sessions.frames({ computerSessionId: id });
    expect(items).toMatchObject([
      { n: 1, result: 'ok', hadPicture: true, frame: expect.stringMatching(/^blb_/) as string },
      { n: 2, action: 'type', result: 'denied', hadPicture: false, frame: null },
    ]);
  });

  it('the live view gives the last picture, and ends with the session', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const { id } = await started(t, actor);
    await click(t, id);
    const types: string[] = [];
    const watching = (async () => {
      for await (const item of await t.client.computer.live({ computerSessionId: id }))
        types.push(item.type);
    })();
    await t.drive(vi.waitFor(() => expect(types).toContain('items'), POLL));
    await t.drive(t.computer.sessions.end(id, 'completed'));
    await t.drive(watching);
    expect(types.at(-1)).toBe('end');
  });
});

describe('a Core that died', () => {
  it('ends the session as failed, interrupts its run and repeats nothing', async () => {
    const t = await sessionCore();
    const [first, second] = await t.runs(2);
    if (!first || !second) throw new Error('no runs');
    const { id } = await started(t, first);
    t.desktop(second).catch(() => undefined);
    await vi.waitFor(() => expect(t.status(second.runId)?.status).toBe('held'), POLL);
    t.crash();

    const after = await sessionCore({ dataDir: t.dataDir });
    expect(after.computer.sessions.get(id)).toMatchObject({ state: 'ended', endReason: 'failed' });
    expect(after.computer.sessions.live()).toEqual([]);
    expect(after.status(first.runId)?.status).toBe('interrupted');
    // The screen is free, so nobody waits for it.
    expect(after.status(second.runId)?.hold_reason).not.toBe('computer-busy');
    expect(after.desk.inputs()).toEqual([]);
  });

  it('closes the question of a start, which nobody can use any more', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    t.desktop(actor).catch(() => undefined);
    const { id } = await t.question();
    t.crash();
    const after = await sessionCore({ dataDir: t.dataDir });
    expect((await after.client.approvals.list({ state: 'pending' })).items).toEqual([]);
    expect(after.status(actor.runId)?.status).toBe('interrupted');
    await expect(
      after.client.approvals.answer({ approvalId: id, answer: 'allow-once', clickAt: 1 }),
    ).rejects.toMatchObject(code('approval.already_resolved'));
  });
});

describe('limits of the routes', () => {
  it('a Core without a screen says so and starts none', async () => {
    const t = await sessionCore({ screen: false });
    const { desktop, live } = await t.client.computer.status({});
    expect(desktop).toMatchObject({
      platformSupport: 'unavailable',
      hotkeyRegistered: false,
      permissions: { screen: 'unsupported', accessibility: 'unsupported' },
    });
    expect(live).toEqual([]);
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    await expect(t.desktop(actor)).rejects.toMatchObject(code('computer.unsupported'));
  });

  it('refuses a cursor that Koda did not make and a session that never was', async () => {
    const t = await sessionCore({ screen: false });
    await expect(t.client.computer.sessions.list({ cursor: 'e30' })).rejects.toMatchObject(
      code('rpc.invalid_input'),
    );
    const computerSessionId = 'cus_01JM0CK0000000000000000009';
    for (const work of [
      t.client.computer.sessions.frames({ computerSessionId }),
      t.client.computer.stop({ computerSessionId }),
      t.client.computer.resume({ computerSessionId }),
    ])
      await expect(work).rejects.toMatchObject(code('computer.not_found'));
  });
});
