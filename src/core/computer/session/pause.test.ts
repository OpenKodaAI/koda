import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import type { ComputerAction } from '../ports';
import { codeOf, RETINA, sessionBench, type BenchOptions } from './testing';

const bench = (options?: BenchOptions) => sessionBench(migratedTestDb(), seedToolRun, options);
const apr = (n: number) => `apr_01JF000000000000000000000${String(n)}`;
type Bench = ReturnType<typeof bench>;
const click: ComputerAction<void> = {
  class: 'pointer',
  name: 'click',
  params: {},
  run: (step) => step.input.click({ x: 100, y: 100 }, 'left', 1),
};
const key: ComputerAction<void> = {
  class: 'keyboard',
  name: 'key',
  params: {},
  run: (step) => step.input.key({ key: 'Enter' } as never),
};
const nothing: ComputerAction<void> = { ...click, run: async () => undefined };
const state = (b: Bench, id: string) => b.sessions.get(id)?.state;

/** Drives the clock a little without a promise to wait for. */
const pass = (b: Bench, ms: number) =>
  b.settle(new Promise<void>((resolve) => void b.clock.setTimer(ms, resolve)));

describe('the person at the desk', () => {
  it('L23 AC 6: 30 px between two actions pause; 30 px during an answer do not', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    await b.settle(b.sessions.act(id, click));
    b.desk.person(30);
    const work = codeOf(b.sessions.act(id, click));
    await pass(b, 2_000);
    expect(b.sessions.get(id)).toMatchObject({ state: 'paused', pausedBy: 'user_input' });
    expect(b.desk.inputs()).toHaveLength(1);
    expect(b.waits.at(-1)?.waiting).toBe('input');
    expect(b.news.at(-1)?.name).toBe('computer.user_input_detected');
    await b.settle(b.sessions.resume(id, 'local-desktop'));
    // The model has to look again first.
    expect(await b.settle(work)).toBe('computer.paused');
    expect(b.waits.at(-1)?.waiting).toBeNull();

    const { runId } = b.sessions.get(id) ?? { runId: '' };
    b.sessions.onApproval(runId, apr(1), 'requested');
    expect(state(b, id)).toBe('awaiting_approval');
    b.desk.person(30);
    b.sessions.onApproval(runId, apr(1), 'allowed');
    expect(await codeOf(b.settle(b.sessions.act(id, click)))).toBe('ok');
    expect(b.desk.inputs()).toHaveLength(2);
  });

  it('a key of the person pauses before the next key of Koda', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    await b.settle(b.sessions.act(id, key));
    b.clock.advance(300);
    b.desk.person();
    const work = codeOf(b.sessions.act(id, key));
    await pass(b, 2_000);
    expect(state(b, id)).toBe('paused');
    expect(b.desk.inputs()).toHaveLength(1);
    await b.settle(b.sessions.end(id, 'stopped_by_user'));
    expect(await work).toBe('computer.ended');
  });

  it('Koda alone never pauses itself', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    for (const [n, ms] of [0, 90, 400, 999, 3_000, 61_000].entries()) {
      expect(await codeOf(b.settle(b.sessions.act(id, n % 2 ? key : click)))).toBe('ok');
      b.clock.advance(ms);
    }
    expect(b.desk.inputs()).toHaveLength(6);
  });

  it('only one call waits; the others fail at once', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    b.sessions.pause(id, 'user_input');
    const first = codeOf(b.sessions.act(id, click));
    const other = codeOf(b.sessions.act(id, click));
    await pass(b, 500);
    await b.settle(b.sessions.resume(id, 'local-desktop'));
    expect(await b.settle(first)).toBe('computer.paused');
    expect(await b.settle(other)).toBe('ok');
  });

  it('a display that comes or goes pauses, and a resume takes the one that is there', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const [main] = b.desk.facts.displays;
    b.desk.changeDisplays();
    expect(b.sessions.get(id)?.pausedBy).toBe('display_changed');
    b.desk.facts.displays = [
      { ...main, id: '7', x: -1_920, y: 0, widthPx: 1_920, heightPx: 1_080, scale: 1 } as never,
    ];
    await b.settle(b.sessions.resume(id, 'local-desktop'));
    const at = await b.settle(
      b.sessions.act(id, { ...click, run: async (step) => step.point({ x: 0, y: 0 }) }),
    );
    expect(at).toEqual({ x: -1_920, y: 0 });
    // The sign goes to the screen that the agent controls now.
    expect(b.desk.named('computer.indicator.show').at(-1)?.params).toMatchObject({
      displayId: '7',
    });
  });

  /** The same screen in another mode of the same shape: a capture of the old size still fits. */
  const scaled = { ...RETINA, widthPx: 1_680, heightPx: 1_050, scale: 1 };

  it.each(['allowed', 'denied', 'cancelled'] as const)(
    'L23 §4.1: the screens change while a question waits, so a click that was %s does not start',
    async (news) => {
      const b = bench();
      const { id, runId } = await b.open('desktop');
      b.sessions.onApproval(runId, apr(1), 'requested');
      b.desk.facts.displays = [scaled];
      b.desk.changeDisplays();
      expect(state(b, id)).toBe('awaiting_approval');
      const work = codeOf(b.sessions.act(id, click));
      b.sessions.onApproval(runId, apr(1), news);
      expect(b.sessions.get(id)).toMatchObject({ state: 'paused', pausedBy: 'display_changed' });
      expect(b.log.at(-1)).toMatchObject({
        type: 'computer.paused',
        payload: { cause: 'display_changed' },
      });
      await pass(b, 1_500);
      await b.settle(b.sessions.resume(id, 'local-desktop'));
      expect(await b.settle(work)).toBe('computer.paused');
      expect([state(b, id), b.desk.inputs()]).toEqual(['active', []]);
      // Once is enough: the next question ends in an active session.
      b.sessions.onApproval(runId, apr(2), 'requested');
      b.sessions.onApproval(runId, apr(2), 'allowed');
      expect(state(b, id)).toBe('active');
    },
  );

  it('L23 §4.1: the screens change before the start is allowed, so nothing starts', async () => {
    const b = bench({
      approval: async () => {
        b.desk.changeDisplays();
        return 'allowed';
      },
    });
    const { id } = await b.open('desktop');
    expect(b.sessions.get(id)).toMatchObject({ state: 'paused', pausedBy: 'display_changed' });
    expect((await b.settle(b.sessions.resume(id, 'local-desktop'))).state).toBe('active');
    expect(await codeOf(b.settle(b.sessions.act(id, click)))).toBe('ok');
  });

  it('L23 §4.1: the screens change again while the person resumes', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    b.desk.changeDisplays();
    b.desk.facts.displays = [scaled];
    b.desk.facts.answer = (method) => {
      if (method !== 'computer.indicator.show') return undefined;
      b.desk.changeDisplays();
      return { ok: true };
    };
    const view = await b.settle(b.sessions.resume(id, 'local-desktop'));
    expect(view).toMatchObject({ state: 'paused', pausedBy: 'display_changed' });
    b.desk.facts.answer = undefined;
    expect((await b.settle(b.sessions.resume(id, 'local-desktop'))).state).toBe('active');
  });

  it.each([
    ['another resolution', [scaled]],
    ['another place', [{ ...RETINA, x: 1_920 }]],
    ['gone', []],
  ])('looks at the screen before each action, also when nobody told: %s', async (_, displays) => {
    const b = bench();
    const { id } = await b.open('desktop');
    await b.settle(b.sessions.act(id, click));
    b.desk.facts.displays = displays;
    const work = codeOf(b.sessions.act(id, click));
    await pass(b, 2_000);
    expect(b.sessions.get(id)).toMatchObject({ state: 'paused', pausedBy: 'display_changed' });
    await b.settle(b.sessions.end(id, 'stopped_by_user'));
    expect(await work).toBe('computer.ended');
    expect(b.desk.inputs()).toHaveLength(1);
  });

  it('only the person at this computer resumes', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const resume = (by: string) => codeOf(b.settle(b.sessions.resume(id, by as never)));
    expect(await resume('local-desktop')).toBe('computer.not_paused');
    b.sessions.pause(id, 'user_input');
    expect(await resume('device:dev_1')).toBe('rpc.forbidden');
    expect(state(b, id)).toBe('paused');
    expect(await codeOf(b.sessions.resume('cus_unknown', 'local-desktop'))).toBe(
      'computer.not_found',
    );
  });
});

describe('approvals of the run', () => {
  it('hold every action until the last one is answered, and show the panel', async () => {
    const b = bench();
    const { id, runId } = await b.open('desktop');
    b.sessions.onApproval(runId, apr(1), 'requested');
    b.sessions.onApproval(runId, apr(2), 'requested');
    const work = b.sessions.act(id, click);
    b.sessions.onApproval(runId, apr(1), 'denied');
    await pass(b, 1_500);
    expect([state(b, id), b.desk.inputs().length]).toEqual(['awaiting_approval', 0]);
    expect(b.desk.named('computer.approvalPanel.show').at(-1)?.params).toMatchObject({
      approvalIds: [apr(2)],
    });
    b.sessions.onApproval(runId, apr(2), 'allowed');
    await b.settle(work);
    expect(b.desk.inputs()).toHaveLength(1);
    expect(b.desk.named('computer.approvalPanel.hide')).toHaveLength(1);
    // An answer to something of another run changes nothing.
    b.sessions.onApproval('run_other', apr(3), 'expired');
    b.sessions.onApproval(runId, apr(9), 'expired');
    expect(state(b, id)).toBe('active');
  });

  it('nobody answers in time: the session ends', async () => {
    const b = bench();
    const { id, runId } = await b.open('desktop');
    b.sessions.onApproval(runId, apr(1), 'requested');
    b.sessions.onApproval(runId, apr(1), 'expired');
    expect(b.sessions.get(id)?.endReason).toBe('timeout');
  });
});

describe('a take-over', () => {
  const take = (b: Bench, id: string, signal = new AbortController().signal) =>
    b.sessions.takeOver(id, { reasonKey: 'computer.takeover.captcha', signal });

  it('L23 AC 9: rejects every action, and a done gives the page back', async () => {
    const b = bench();
    const { id } = await b.open('browser');
    const taken = take(b, id);
    await vi.waitFor(() => expect(state(b, id)).toBe('taken_over'));
    expect(b.sessions.get(id)?.takeover?.reasonKey).toBe('computer.takeover.captcha');
    const shots = b.web.shots();
    expect(await codeOf(b.settle(b.sessions.act(id, nothing)))).toBe('computer.taken_over');
    expect(b.web.shots()).toBe(shots);
    expect(b.web.inUse.at(-1)).toMatchObject({ id, inUse: true });
    b.clock.advance(5_000);
    const view = await b.settle(b.sessions.takeOverDone(id, 'local-desktop'));
    expect(view.state).toBe('active');
    expect((await taken).takenOverMs).toBeGreaterThanOrEqual(5_000);
    expect(b.log.at(-1)).toMatchObject({ type: 'computer.takeover_ended' });
    expect(b.log.at(-1)?.payload.afterFrame).toBeDefined();
    expect(b.web.inUse.at(-1)?.inUse).toBe(false);
    expect(b.waits.map(({ waiting }) => waiting)).toEqual(['input', null]);
    expect(await codeOf(b.sessions.takeOverDone(id, 'local-desktop'))).toBe(
      'computer.not_taken_over',
    );
  });

  it('R5204: a clock that is set back meanwhile changes neither its length nor its end', async () => {
    const b = bench();
    const { id } = await b.open('browser');
    const taken = take(b, id);
    await vi.waitFor(() => expect(state(b, id)).toBe('taken_over'));
    b.clock.advance(5_000);
    b.clock.setWall(b.clock.now() - 10 * 60_000);
    await b.settle(b.sessions.takeOverDone(id, 'local-desktop'));
    const { takenOverMs } = await taken;
    expect(takenOverMs).toBeGreaterThanOrEqual(5_000);
    expect(takenOverMs).toBeLessThan(10_000);

    const late = codeOf(take(b, id));
    await vi.waitFor(() => expect(state(b, id)).toBe('taken_over'));
    b.clock.setWall(b.clock.now() - 10 * 60_000);
    b.clock.advance(30 * 60_000);
    expect(await late).toBe('computer.ended');
  });

  it('waits for the action that runs, and no other one slips in between', async () => {
    const b = bench();
    const { id } = await b.open('browser');
    let release: () => void = () => undefined;
    const running = b.sessions.act(id, {
      ...nothing,
      run: () => new Promise<void>((resolve) => (release = resolve)),
    });
    await pass(b, 10);
    const taken = take(b, id);
    const after = codeOf(b.sessions.act(id, nothing));
    expect(state(b, id)).toBe('active');
    release();
    await b.settle(running);
    expect(await b.settle(after)).toBe('computer.taken_over');
    await b.settle(b.sessions.takeOverDone(id, 'local-desktop'));
    await taken;
  });

  it('L23 AC 9: nobody comes for 30 minutes, so the session ends and the run is held', async () => {
    const b = bench();
    const { id, runId } = await b.open('browser');
    const taken = codeOf(take(b, id));
    await vi.waitFor(() => expect(state(b, id)).toBe('taken_over'));
    b.clock.advance(29 * 60_000);
    expect(state(b, id)).toBe('taken_over');
    b.clock.advance(60_000);
    expect(await taken).toBe('computer.ended');
    expect([b.sessions.get(id)?.endReason, b.held]).toEqual(['timeout', [runId]]);
  });

  it('L23 AC 26: the setting shortens the wait to 5 minutes', async () => {
    const b = bench({ settings: { takeOverMinutes: 5 } });
    const { id } = await b.open('browser');
    const taken = codeOf(take(b, id));
    await vi.waitFor(() => expect(state(b, id)).toBe('taken_over'));
    b.clock.advance(5 * 60_000 - 1);
    expect(state(b, id)).toBe('taken_over');
    b.clock.advance(1);
    expect(await taken).toBe('computer.ended');
  });

  it('a stop and a cancelled run end it', async () => {
    const b = bench();
    const stop = new AbortController();
    const { id } = await b.open('browser');
    const taken = codeOf(take(b, id, stop.signal));
    await vi.waitFor(() => expect(state(b, id)).toBe('taken_over'));
    stop.abort();
    expect(await taken).toBe('computer.ended');
    expect(b.sessions.get(id)?.endReason).toBe('run_ended');
    expect(b.held).toEqual([]);
  });
});
