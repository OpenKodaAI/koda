import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { codeOf, RETINA, sessionBench, type BenchOptions } from './testing';

const bench = (options?: BenchOptions) => sessionBench(migratedTestDb(), seedToolRun, options);
const forever = () => new Promise<never>(() => undefined);

describe('the start of a desktop session', () => {
  it('shows the sign, asks the person and is active only after the answer', async () => {
    const order: string[] = [];
    let answer: (value: 'allowed') => void = () => undefined;
    const b = bench({
      approval: () => {
        order.push(`ask after ${b.desk.named('computer.indicator.show').length} sign`);
        return new Promise((resolve) => (answer = resolve));
      },
    });
    const opening = b.open('desktop');
    await vi.waitFor(() => expect(order).toEqual(['ask after 1 sign']));
    const [waiting] = b.sessions.live();
    expect(waiting?.state).toBe('awaiting_approval');
    expect(b.desk.calls).toEqual([]);
    answer('allowed');
    expect((await opening).state).toBe('active');
    expect(b.news.map(({ name }) => name)).toEqual(['computer.session_started']);
    expect(b.log[0]).toMatchObject({
      type: 'computer.started',
      payload: { kind: 'desktop', backend: 'robotjs', display: { widthPx: 2880, scale: 2 } },
    });
  });

  it.each([
    ['denied', 'guardrail.denied', 'stopped_by_user'],
    ['expired', 'computer.ended', 'timeout'],
  ] as const)(
    'an answer "%s" ends the session before anything moved',
    async (answer, code, end) => {
      const b = bench({ approval: async () => answer });
      expect(await codeOf(b.open('desktop'))).toBe(code);
      expect(b.desk.inputs()).toEqual([]);
      expect(b.sessions.live()).toEqual([]);
      expect(b.log.at(-1)).toMatchObject({ type: 'computer.ended', payload: { reason: end } });
    },
  );

  it('L23 AC 12: an unattended run gets `computer.unattended_denied` and nobody is asked', async () => {
    const ask = vi.fn();
    const b = bench({ approval: ask });
    expect(await codeOf(b.open('desktop', b.actor({ unattended: true })))).toBe(
      'computer.unattended_denied',
    );
    // The engine says it, also when the caller does not.
    const actor = b.actor();
    b.deps.db.write(({ conn }) =>
      conn.prepare('UPDATE runs SET unattended = 1 WHERE id = ?').run(actor.runId),
    );
    expect(await codeOf(b.open('desktop', actor))).toBe('computer.unattended_denied');
    expect(ask).not.toHaveBeenCalled();
    expect(b.desk.bridge).toEqual([]);
  });

  it('refuses while something is missing, and says what', async () => {
    const cases: [string, (b: ReturnType<typeof bench>) => void][] = [
      ['computer.disabled', (b) => (b.settings.desktopEnabled = false)],
      ['computer.unsupported', (b) => (b.desk.facts.support = 'wayland-no-portal')],
      ['computer.hotkey_unavailable', (b) => (b.desk.facts.hotkey = false)],
      [
        'computer.permission_missing',
        (b) => (b.desk.facts.permissions = { screen: 'denied', accessibility: 'granted' }),
      ],
      [
        'computer.permission_stale',
        (b) => (b.desk.facts.permissions = { screen: 'granted', accessibility: 'stale' }),
      ],
      ['computer.unsupported', (b) => (b.desk.facts.displays = [])],
      // Nobody knows whether the desktop has a portal, which is no "no".
      ['computer.driver_failed', (b) => (b.desk.facts.known = false)],
    ];
    for (const [code, breakIt] of cases) {
      const b = bench();
      breakIt(b);
      expect(await codeOf(b.open('desktop'))).toBe(code);
      expect(b.sessions.live()).toEqual([]);
      expect(b.desk.named('computer.indicator.show')).toEqual([]);
      if (code.includes('permission'))
        expect(b.news.at(-1)?.name).toBe('computer.permission_missing');
      // The refusal keeps nobody else out.
      b.settings.desktopEnabled = true;
    }
    expect(await codeOf(bench({ noDesktop: true }).open('desktop'))).toBe('computer.unsupported');
  });

  it('does not start without the sign that shows who controls the screen', async () => {
    const b = bench();
    b.desk.facts.answer = (method) => {
      if (method === 'computer.indicator.show') throw new Error('no window');
      return undefined;
    };
    expect(await codeOf(b.open('desktop'))).toContain('no window');
    expect(b.sessions.live()).toEqual([]);
    expect(b.log.at(-1)).toMatchObject({ payload: { reason: 'failed' } });
  });

  it.each([true, false])(
    'L23 §5.3: takes the screen that is there after the question (news of the change: %s)',
    async (news) => {
      let answer: (value: 'allowed') => void = () => undefined;
      const b = bench({ approval: () => new Promise((resolve) => (answer = resolve)) });
      const opened: unknown[] = [];
      const { driver } = b.desk.platform.host;
      b.desk.platform.host.driver = (backend, display) => {
        opened.push(display.id);
        return driver(backend, display);
      };
      const opening = b.open('desktop');
      await vi.waitFor(() => expect(b.sessions.live()[0]?.state).toBe('awaiting_approval'));
      const other = { widthPx: 1_920, heightPx: 1_080, scale: 1, x: -1_920, y: 0 };
      b.desk.facts.displays = [{ ...RETINA, ...other, id: '7' }];
      if (news) b.desk.changeDisplays();
      answer('allowed');
      const { id, state } = await opening;
      expect([opened, state]).toEqual([['7'], news ? 'paused' : 'active']);
      expect(b.desk.named('computer.indicator.show').at(-1)?.params).toMatchObject({
        displayId: '7',
      });
      if (news) await b.settle(b.sessions.resume(id, 'local-desktop'));
      const at = b.sessions.act(id, {
        name: 'click',
        class: 'pointer',
        params: {},
        run: async (step) => step.point({ x: 0, y: 0 }),
      });
      expect(await b.settle(at)).toEqual({ x: -1_920, y: 0 });
    },
  );

  it('L23 AC 13: a second run gets `computer.busy`, also while the first one is only asking', async () => {
    const b = bench({ approval: forever });
    void b.open('desktop').catch(() => undefined);
    expect(await codeOf(b.open('desktop'))).toBe('computer.busy');
    await vi.waitFor(() => expect(b.sessions.live()).toHaveLength(1));
    expect(await codeOf(b.open('desktop'))).toBe('computer.busy');
    await b.settle(b.sessions.endAll('stopped_by_user'));
  });

  it('says that the screen is free when its checks end without a session, whatever the reason', async () => {
    const b = bench();
    let free = 0;
    b.sessions.onScreenFree(() => (free += 1));
    b.desk.facts.permissions = { screen: 'denied', accessibility: 'granted' };
    expect(await codeOf(b.open('desktop'))).toBe('computer.permission_missing');
    expect(free).toBe(1);
    b.desk.facts.permissions = { screen: 'granted', accessibility: 'granted' };
    b.desk.facts.answer = (method) => {
      if (method === 'computer.displays') throw new Error('no answer');
      return undefined;
    };
    expect(await codeOf(b.open('desktop'))).toContain('no answer');
    expect(free).toBe(2);
    b.desk.facts.answer = undefined;
    const stop = new AbortController();
    const stopped = codeOf(b.open('desktop', b.actor(), stop.signal));
    stop.abort();
    expect(await stopped).toBe('rpc.cancelled');
    expect(free).toBe(3);
    // A session has the screen until its end.
    const { id } = await b.open('desktop');
    expect(free).toBe(3);
    await b.settle(b.sessions.end(id, 'completed'));
    expect(free).toBe(4);
  });

  it('two calls of one run share one session and one question', async () => {
    const ask = vi.fn(async () => 'allowed' as const);
    const b = bench({ approval: ask });
    const actor = b.actor();
    const [one, two] = await Promise.all([b.open('desktop', actor), b.open('desktop', actor)]);
    expect(one.id).toBe(two.id);
    expect((await b.open('desktop', actor)).id).toBe(one.id);
    expect(ask).toHaveBeenCalledOnce();
  });

  it('a cancelled call and a stop take the question back', async () => {
    let signal: AbortSignal | undefined;
    const b = bench({
      approval: (input) => {
        signal = input.signal;
        return forever();
      },
    });
    const stop = new AbortController();
    const first = codeOf(b.open('desktop', b.actor(), stop.signal));
    await vi.waitFor(() => expect(signal).toBeDefined());
    stop.abort();
    expect(await first).toBe('computer.ended');
    expect(signal?.aborted).toBe(true);
    signal = undefined;
    const second = codeOf(b.open('desktop'));
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(await b.settle(b.sessions.endAll('hotkey'))).toBe(1);
    expect(await second).toBe('computer.ended');
    expect(b.desk.inputs()).toEqual([]);
  });

  it('three lost drivers in ten minutes switch desktop use off until Koda starts again', async () => {
    const b = bench();
    for (let n = 0; n < 3; n += 1) {
      const { id } = await b.open('desktop');
      b.desk.loseDriver();
      expect(b.sessions.get(id)?.endReason).toBe('failed');
      expect(b.sessions.needsRelaunch()).toBe(n === 2);
    }
    expect(await codeOf(b.open('desktop'))).toBe('computer.disabled');
  });

  it('L23 §6: a sharing that ended is no death of the driver, however often', async () => {
    const b = bench();
    for (let n = 0; n < 5; n += 1) {
      const { id } = await b.open('desktop');
      b.desk.loseDriver('ended');
      expect(b.sessions.get(id)?.endReason).toBe('failed');
    }
    expect(b.sessions.needsRelaunch()).toBe(false);
    expect((await b.open('desktop')).state).toBe('active');
  });
});

describe('the start of a browser session', () => {
  it('does not ask and holds nothing back', async () => {
    const ask = vi.fn();
    const b = bench({ approval: ask, noDesktop: true });
    const [one, two] = [await b.open('browser'), await b.open('browser')];
    expect([one.state, two.state]).toEqual(['active', 'active']);
    expect(ask).not.toHaveBeenCalled();
  });

  it('L23 AC 13: no free context leaves no session behind', async () => {
    const b = bench();
    b.web.facts.busy = true;
    expect(await codeOf(b.open('browser'))).toBe('computer.busy');
    expect([b.log, b.sessions.live()]).toEqual([[], []]);
  });

  it('gives the browser back when the run stopped while it opened', async () => {
    const b = bench();
    const stop = new AbortController();
    const opening = codeOf(b.open('browser', b.actor(), stop.signal));
    stop.abort();
    expect(await opening).toBe('rpc.cancelled');
    expect(b.web.released()).toBe(1);
    expect(b.sessions.live()).toEqual([]);
  });

  it('L23 AC 29: a run on a host has the browser of this computer and no screen', async () => {
    const b = bench();
    const session = await b.open('browser', b.actor({ hostId: 'hst_1' }));
    expect(session.state).toBe('active');
    // The row names the machine whose browser it is (L23 §2.2).
    expect(session).not.toHaveProperty('hostId');
    expect(await codeOf(b.open('desktop', b.actor({ hostId: 'hst_1' })))).toBe(
      'computer.unsupported',
    );
  });
});
