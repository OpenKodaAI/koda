import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import type { ActionStep, ComputerAction } from '../ports';
import { typedParts } from './input';
import { codeOf, sessionBench, type BenchOptions } from './testing';

const bench = (options?: BenchOptions) => sessionBench(migratedTestDb(), seedToolRun, options);
type Bench = ReturnType<typeof bench>;

const action = <T>(
  run: (step: ActionStep) => Promise<T>,
  more: Partial<ComputerAction<T>> = {},
): ComputerAction<T> => ({ class: 'pointer', name: 'click', params: {}, run, ...more });

const click = (x: number, y: number) =>
  action(async (step) => step.input.click(step.point({ x, y }), 'left', 1), { params: { x, y } });
const events = (b: Bench) => b.log.filter(({ type }) => type === 'computer.action');

describe('an action', () => {
  it('L23 AC 1: a click at the scaled centre lands on the logical point (720, 450)', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const [, picture] = [0, { widthPx: 1356, heightPx: 848 }];
    await b.settle(b.sessions.act(id, click(picture.widthPx / 2, picture.heightPx / 2)));
    expect(b.desk.inputs()).toEqual([{ op: 'click', args: [{ x: 720, y: 450 }, 'left', 1] }]);
    // The computer that counts in pixels gets them.
    const other = bench({ platform: 'win32' });
    const { id: second } = await other.open('desktop');
    await other.settle(other.sessions.act(second, click(678, 424)));
    expect(other.desk.inputs()[0]?.args[0]).toEqual({ x: 1440, y: 900 });
  });

  it('L23 AC 2: a coordinate 3 % outside is refused and the driver hears nothing', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const work = b.settle(b.sessions.act(id, click(1356 * 1.03, 10)));
    expect(await codeOf(work)).toBe('computer.out_of_bounds');
    expect(b.desk.inputs()).toEqual([]);
    expect(events(b)[0]?.payload).toMatchObject({
      n: 1,
      result: 'error',
      errorCode: 'computer.out_of_bounds',
    });
    expect(b.sessions.get(id)?.state).toBe('active');
  });

  it('L23 AC 40: the third coordinate outside in a row ends the session as failed', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const wrong = () => codeOf(b.settle(b.sessions.act(id, click(5_000, 5_000))));
    await wrong();
    await wrong();
    await b.settle(b.sessions.act(id, click(10, 10)));
    await wrong();
    await wrong();
    expect(b.sessions.get(id)?.state).toBe('active');
    expect(await wrong()).toBe('computer.out_of_bounds');
    expect(b.sessions.get(id)).toMatchObject({ state: 'ended', endReason: 'failed' });
    expect(b.desk.inputs()).toHaveLength(1);
    expect(await codeOf(b.settle(b.sessions.act(id, click(10, 10))))).toBe('computer.ended');
  });

  it('L23 §5.7: the sign says the kind of the action while it runs, and nothing after it', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const sign = () =>
      b.desk
        .named('computer.indicator.update')
        .map(({ params }) => (params as { actionKey: string | null }).actionKey);
    const during: unknown[] = [];
    b.desk.state.before = () => void during.push(sign().at(-1));
    const typed = action((step) => step.type('hunter2 is secret'), {
      class: 'keyboard',
      name: 'type',
      params: { characters: 17 },
    });
    await b.settle(b.sessions.act(id, click(10, 10)));
    await b.settle(b.sessions.act(id, typed));
    await codeOf(b.settle(b.sessions.act(id, click(5_000, 10))));
    expect(during).toEqual(['computer.desktop.action.pointer', 'computer.desktop.action.keyboard']);
    expect(sign()).toEqual([
      'computer.desktop.action.pointer',
      null,
      'computer.desktop.action.keyboard',
      null,
      'computer.desktop.action.pointer',
      null,
    ]);
    for (const { params } of b.desk.named('computer.indicator.update'))
      expect(params).toEqual({
        sessionId: id,
        agentName: expect.any(String) as string,
        actionKey: (params as { actionKey: string | null }).actionKey,
      });

    // A sign that does not answer stops no action, and a session that ended has no sign.
    b.desk.facts.answer = (method) =>
      method === 'computer.indicator.update' ? Promise.reject(new Error('gone')) : undefined;
    await b.settle(b.sessions.act(id, click(10, 10)));
    const before = sign().length;
    const last = b.sessions.act(
      id,
      action(async () => void (await b.sessions.end(id, 'stopped_by_user'))),
    );
    expect(await codeOf(b.settle(last))).toBe('computer.ended');
    expect(sign().slice(before)).toEqual(['computer.desktop.action.pointer']);
  });

  it('takes a picture before and after, and one for a look', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const order: string[] = [];
    b.pictures.facts.before = () => void order.push('picture');
    b.desk.state.before = (op) => void order.push(op);
    await b.settle(b.sessions.act(id, click(10, 10)));
    expect(order).toEqual(['picture', 'click', 'picture']);
    const [first] = events(b);
    expect(first?.payload.beforeFrame).not.toBe(first?.payload.afterFrame);
    const shown = await b.settle(
      b.sessions.act(
        id,
        action((step) => step.picture(), { class: 'observe', name: 'screenshot' }),
      ),
    );
    expect(shown).toMatchObject({ mime: 'image/png', widthPx: 1356, heightPx: 848 });
    expect(events(b)[1]?.payload).not.toHaveProperty('beforeFrame');
    expect(b.pictures.saved).toHaveLength(3);
  });

  it('a zoom shows a part of the screen at full size', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const look = (region: [number, number, number, number]) =>
      b.settle(
        b.sessions.act(
          id,
          action((step) => step.picture({ region }), { class: 'observe', name: 'zoom' }),
        ),
      );
    expect(await look([678, 424, 0, 0])).toMatchObject({ widthPx: 1356, heightPx: 848 });
    expect(await codeOf(look([0, 0, 9_000, 10]))).toBe('computer.out_of_bounds');
  });

  it('fails before anything moved when no picture can be made', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    b.desk.facts.answer = (method) =>
      method === 'computer.capture' ? new Promise(() => undefined) : undefined;
    expect(await codeOf(b.settle(b.sessions.act(id, click(10, 10))))).toBe(
      'computer.capture_timeout',
    );
    expect(b.desk.inputs()).toEqual([]);
    // A screen that changed its size would send the click to another place.
    b.desk.facts.answer = (method) =>
      method === 'computer.capture'
        ? { bitmap: new Uint8Array(4), widthPx: 1, heightPx: 1 }
        : undefined;
    expect(await codeOf(b.settle(b.sessions.act(id, click(10, 10))))).toBe(
      'computer.capture_timeout',
    );
    expect(b.desk.inputs()).toEqual([]);
  });

  it('says that it happened when only the picture after fails', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    b.desk.state.before = () => {
      b.pictures.facts.before = () => Promise.reject(new Error('worker'));
    };
    expect(await codeOf(b.settle(b.sessions.act(id, click(10, 10))))).toBe('ok');
    expect(events(b)[0]?.payload).toMatchObject({ result: 'ok' });
    expect(events(b)[0]?.payload).not.toHaveProperty('afterFrame');
  });

  it('never runs two at once, and leaves 250 ms between two pictures', async () => {
    const b = bench();
    const { id } = await b.open('browser');
    let inside = 0;
    let most = 0;
    const times: number[] = [];
    b.web.facts.before = () => void times.push(b.clock.now());
    const slow = () =>
      b.sessions.act(
        id,
        action(async () => {
          most = Math.max(most, (inside += 1));
          await Promise.resolve();
          inside -= 1;
        }),
      );
    await b.settle(Promise.all([slow(), slow(), slow()]));
    expect(most).toBe(1);
    const gaps = times.slice(1).map((at, index) => at - (times[index] ?? 0));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(250);
    expect(events(b).map(({ payload }) => payload.n)).toEqual([1, 2, 3]);
  });

  it('waits no longer for a picture when the clock was set back, and still tells the length', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const wait = (run: () => void) =>
      b.settle(
        b.sessions.act(id, { class: 'observe', name: 'wait', params: {}, run: async () => run() }),
        5_000,
      );
    await wait(() => undefined);
    await wait(() => b.clock.setWall(b.clock.now() - 600_000));
    await wait(() => b.clock.setWall(b.clock.now() + 3_600_000));
    for (const { payload } of events(b)) {
      expect(payload).toMatchObject({ result: 'ok' });
      expect(payload['afterFrame']).toBeDefined();
      expect(payload['durationMs']).toBeLessThan(5_000);
    }
  });

  it('keeps no way to the screen after it returned', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    let kept: ActionStep | undefined;
    await b.settle(
      b.sessions.act(
        id,
        action(async (step) => void (kept = step)),
      ),
    );
    const late = kept?.input.click({ x: 1, y: 1 }, 'left', 1) ?? Promise.resolve();
    expect(await codeOf(late)).toBe('computer.ended');
    expect(await codeOf(kept?.checkpoint() ?? Promise.resolve())).toBe('computer.ended');
    expect(b.desk.inputs()).toEqual([]);
  });

  it('a browser session has no driver and no screen', async () => {
    const b = bench();
    const { id } = await b.open('browser');
    const work = (run: (step: ActionStep) => unknown) =>
      codeOf(
        b.settle(
          b.sessions.act(
            id,
            action(async (step) => void run(step)),
          ),
        ),
      );
    expect(await work((step) => step.input)).toBe('computer.unsupported');
    expect(await work((step) => step.point({ x: 1, y: 1 }))).toBe('computer.unsupported');
  });

  it('stores a denied call without an effect', async () => {
    const b = bench();
    const { id } = await b.open('browser');
    b.sessions.denied(id, { class: 'pointer', name: 'browser_click', params: { ref: 'e1' } });
    expect(events(b)[0]?.payload).toMatchObject({ n: 1, result: 'denied' });
    expect(b.sessions.get(id)?.actionCount).toBe(1);
  });
});

describe('typing', () => {
  it('L23 AC 19: 120 characters are 3 calls, and a stop leaves the rest out', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const text = 'x'.repeat(120);
    const type = action((step) => step.type(text), { class: 'keyboard', name: 'type' });
    await b.settle(b.sessions.act(id, type));
    expect(b.desk.inputs().map(({ args }) => String(args[0]).length)).toEqual([50, 50, 20]);
    expect(b.desk.inputs()[0]?.args[1]).toBe(8);

    let stopped: Promise<unknown> | undefined;
    b.desk.state.before = () => void (stopped ??= b.sessions.end(id, 'hotkey'));
    expect(await codeOf(b.settle(b.sessions.act(id, type)))).toBe('computer.ended');
    await b.settle(stopped ?? Promise.resolve());
    expect(b.desk.inputs()).toHaveLength(4);
    expect(b.desk.calls.at(-1)?.op).toBe('releaseAll');
  });

  it('L23 AC 19: a person who takes the mouse between two parts stops it too', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    b.desk.state.before = (op) => {
      if (op === 'type') b.desk.person(200);
    };
    const work = codeOf(
      b.sessions.act(
        id,
        action((s) => s.type('x'.repeat(120)), { class: 'keyboard', name: 'type' }),
      ),
    );
    b.sessions.machine.live.get(id)?.watchers.add(() => {
      if (b.sessions.get(id)?.state === 'paused') void b.sessions.resume(id, 'local-desktop');
    });
    expect(await b.settle(work)).toBe('computer.paused');
    expect(b.desk.inputs()).toHaveLength(1);
  });

  it('never cuts a character in two and refuses more than 2,000', async () => {
    const text = `${'a'.repeat(49)}😀${'b'.repeat(60)}`;
    expect(typedParts(text).join('')).toBe(text);
    expect(typedParts(text).map((part) => part.length)).toEqual([49, 50, 12]);
    expect(typedParts('')).toEqual([]);
    const b = bench();
    const { id } = await b.open('desktop');
    const work = b.sessions.act(
      id,
      action((step) => step.type('x'.repeat(2_001))),
    );
    expect(await codeOf(b.settle(work))).toBe('rpc.invalid_input');
    expect(b.desk.inputs()).toEqual([]);
  });
});

describe('the limits', () => {
  it('L23 AC 26: the last allowed action still answers and then the session is over', async () => {
    const b = bench({ settings: { desktopMaxActions: 10 } });
    const { id } = await b.open('desktop');
    for (let n = 1; n < 10; n += 1) await b.settle(b.sessions.act(id, click(10, 10)));
    expect(b.sessions.get(id)?.state).toBe('active');
    expect(await codeOf(b.settle(b.sessions.act(id, click(10, 10))))).toBe('ok');
    expect(b.sessions.get(id)?.endReason).toBe('action_limit');
    expect(await codeOf(b.settle(b.sessions.act(id, click(10, 10))))).toBe('computer.ended');
  });

  it('time ends a session, also in the middle of an action', async () => {
    const b = bench({ settings: { browserMaxMinutes: 1 } });
    const { id } = await b.open('browser');
    const work = codeOf(
      b.sessions.act(
        id,
        action(() => new Promise(() => undefined)),
      ),
    );
    await b.settle(vi.waitFor(() => undefined));
    expect(await b.settle(work, 120_000)).toBe('computer.ended');
    expect(b.sessions.get(id)?.endReason).toBe('timeout');
    expect(events(b)[0]?.payload).toMatchObject({ result: 'error', errorCode: 'computer.ended' });
  });
});
