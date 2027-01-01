import { describe, expect, it } from 'vitest';
import { DriverRefusal } from './device';
import { driverRig, fakeDevice, settle } from './testing';

const PANEL = { x: 100, y: 100, width: 200, height: 50 };
const ok = { ok: true };
const refused = (code: string) => ({ ok: false, code });

async function ready(...args: Parameters<typeof driverRig>) {
  const rig = driverRig(...args);
  rig.windows();
  await rig.ask({ op: 'open', backend: 'robotjs' });
  return rig;
}

describe('requests of the Core', () => {
  it('moves, then clicks where it was told', async () => {
    const rig = await ready();
    expect(
      await rig.ask({ op: 'click', at: { x: 5, y: 6 }, button: 'left', count: 2 }),
    ).toMatchObject(ok);
    expect(rig.calls).toEqual([
      ['move', 5, 6],
      ['click', 'left', 2],
    ]);
  });

  it('refuses a message that is not one of its own', async () => {
    const rig = await ready();
    const before = rig.replies.length;
    rig.send({ id: 90, op: 'click', at: { x: 1, y: 1 }, button: 'left', count: 9 });
    rig.send({ id: 91, op: 'run', command: 'ls' });
    rig.send({ id: 92, op: 'type', text: 'x'.repeat(101), delayMs: 0 });
    rig.send({ id: 93, op: 'type', text: 'x', delayMs: 0, secret: 'no' });
    rig.send('click');
    rig.send(null);
    await settle();
    expect(rig.calls).toEqual([]);
    expect(rig.replies.slice(before)).toEqual(
      [90, 91, 92, 93].map((id) => ({ id, ok: false, code: 'computer.driver_failed' })),
    );
  });

  it('does nothing before the device is open and before main named the windows', async () => {
    const rig = driverRig();
    expect(await rig.ask({ op: 'move', to: { x: 1, y: 1 } })).toMatchObject(
      refused('computer.driver_failed'),
    );
    await rig.ask({ op: 'open', backend: 'robotjs' });
    for (const request of [
      { op: 'move', to: { x: 1, y: 1 } },
      { op: 'key', chord: ['a'] },
      { op: 'type', text: 'a', delayMs: 0 },
    ])
      expect(await rig.ask(request)).toMatchObject(refused('computer.driver_failed'));
    expect(rig.calls).toEqual([]);
  });

  it('never repeats what it was given in an error', async () => {
    const rig = await ready();
    rig.device.character = (character) => {
      throw new Error(`cannot type ${character} of canary-text`);
    };
    const reply = await rig.ask({ op: 'type', text: 'canary-text', delayMs: 0 });
    expect(reply).toEqual({ id: reply.id, ok: false, code: 'computer.driver_failed' });
    expect(JSON.stringify([rig.replies, rig.toMain])).not.toContain('canary');
  });

  it('presses nothing for an unknown key', async () => {
    const rig = await ready();
    for (const chord of [['hyper', 'a'], ['nokey'], ['ã'], ['a', 'b']])
      expect(await rig.ask({ op: 'key', chord })).toMatchObject(refused('computer.unsupported'));
    expect(await rig.ask({ op: 'key', chord: ['ctrl', 'Shift', 'T'] })).toMatchObject(ok);
    expect(rig.calls).toEqual([['chord', 'control', 'shift', 't']]);
  });

  it('refuses a click when the pointer did not get there', async () => {
    const rig = await ready({ platform: 'win32' });
    rig.state.dropped = true;
    const click = { op: 'click', at: { x: 50, y: 50 }, button: 'left', count: 1 };
    expect(await rig.ask(click)).toMatchObject(refused('computer.target_elevated'));
    rig.state.dropped = false;
    rig.device.move = () => void (rig.state.at = { x: 400, y: 400 });
    expect(await rig.ask(click)).toMatchObject(refused('computer.driver_failed'));
    expect(rig.calls.filter(([name]) => name === 'click')).toEqual([]);
  });
});

describe('the windows of Koda', () => {
  it('L23 AC 17: a click inside a window and a key while one has the focus reach no device', async () => {
    const rig = await ready();
    rig.windows([PANEL], true);
    const inside = { x: 150, y: 120 };
    const out = { x: 20, y: 20 };
    for (const request of [
      { op: 'move', to: inside },
      { op: 'click', at: inside, button: 'left', count: 1 },
      { op: 'click', at: { x: 100, y: 100 }, button: 'left', count: 1 },
      { op: 'click', at: { x: 299.6, y: 149.6 }, button: 'left', count: 1 },
      { op: 'down', at: inside, button: 'left' },
      { op: 'scroll', at: inside, dx: 0, dy: 10 },
      { op: 'drag', from: out, to: inside },
      { op: 'drag', from: inside, to: out },
      { op: 'key', chord: ['enter'] },
      { op: 'type', text: 'a', delayMs: 0 },
    ])
      expect(await rig.ask(request)).toMatchObject(refused('computer.self_target'));
    expect(rig.calls).toEqual([]);
  });

  it('L23 AC 17: a click outside every window is delivered', async () => {
    const rig = await ready();
    rig.windows([PANEL], false);
    const click = { op: 'click', at: { x: 302, y: 120 }, button: 'left', count: 1 };
    expect(await rig.ask(click)).toMatchObject(ok);
    expect(await rig.ask({ op: 'key', chord: ['enter'] })).toMatchObject(ok);
  });

  it('stops a text at the character where a window of Koda took the focus', async () => {
    let turn = 0;
    const rig = await ready({
      yield: async () => {
        turn += 1;
        if (turn === 3) rig.windows([], true);
      },
    });
    expect(await rig.ask({ op: 'type', text: 'abcdef', delayMs: 0 })).toMatchObject(
      refused('computer.self_target'),
    );
    expect(rig.calls).toEqual([
      ['character', 'a'],
      ['character', 'b'],
    ]);
  });

  it('lets a button go although the place of its end is refused', async () => {
    const rig = await ready();
    await rig.ask({ op: 'down', at: { x: 5, y: 5 }, button: 'left' });
    rig.windows([PANEL]);
    expect(await rig.ask({ op: 'up', at: { x: 150, y: 120 }, button: 'left' })).toMatchObject(
      refused('computer.self_target'),
    );
    expect(rig.calls.at(-1)).toEqual(['up', 'left']);
    expect(rig.calls).not.toContainEqual(['move', 150, 120]);
  });

  it('does not check the place where the system tells none', async () => {
    const rig = await ready();
    rig.windows(null, false);
    const click = { op: 'click', at: { x: 150, y: 120 }, button: 'left', count: 1 };
    expect(await rig.ask(click)).toMatchObject(ok);
  });
});

describe('a stop', () => {
  it('releases at once, ends a running text and drops what waited', async () => {
    let turn = 0;
    const rig = await ready({
      yield: async () => {
        turn += 1;
        if (turn === 2) rig.driver.fromMain({ type: 'releaseAll' });
        await settle();
      },
    });
    const text = rig.ask({ op: 'type', text: 'abcdef', delayMs: 0 });
    const later = rig.ask({ op: 'click', at: { x: 1, y: 1 }, button: 'left', count: 1 });
    expect(await text).toMatchObject(refused('computer.driver_failed'));
    expect(await later).toMatchObject(refused('computer.driver_failed'));
    expect(rig.calls).toEqual([['character', 'a'], ['releaseAll']]);
    expect(rig.toMain).toEqual([{ type: 'released' }]);
  });

  it('opens the device by itself, because a fresh process has only this job', async () => {
    const rig = driverRig();
    rig.driver.fromMain({ type: 'releaseAll' });
    await settle();
    expect(rig.calls).toEqual([['releaseAll']]);
    expect(rig.toMain).toEqual([{ type: 'released' }]);
  });

  it('releases when the port of the Core closes', async () => {
    const rig = await ready();
    await rig.ask({ op: 'down', at: { x: 5, y: 5 }, button: 'left' });
    rig.driver.coreGone();
    await settle();
    expect(rig.calls.at(-1)).toEqual(['releaseAll']);
  });
});

describe('injected events', () => {
  async function injected(rig: Awaited<ReturnType<typeof ready>>, at: number) {
    rig.driver.fromMain({ type: 'wasInjected', id: 7, at });
    return rig.toMain.at(-1);
  }

  it('L23 AC 36: knows a click of its own within 100 ms and no other', async () => {
    const rig = await ready();
    await rig.ask({ op: 'click', at: { x: 5, y: 6 }, button: 'left', count: 1 });
    const at = rig.now();
    rig.advance(500);
    const yes = { type: 'wasInjected', id: 7, injected: true };
    const no = { ...yes, injected: false };
    expect(await injected(rig, at)).toEqual(yes);
    expect(await injected(rig, at + 100)).toEqual(yes);
    expect(await injected(rig, at - 100)).toEqual(yes);
    expect(await injected(rig, at + 150)).toEqual(no);
    expect(await injected(rig, at + 500)).toEqual(no);
  });

  it('a key is not a click, and answers come while a text is typed', async () => {
    const rig = await ready({ yield: settle });
    const text = rig.ask({ op: 'type', text: 'abc', delayMs: 0 });
    await settle();
    expect(await injected(rig, rig.now())).toMatchObject({ injected: false });
    expect(rig.replies).toHaveLength(1);
    await text;
    const activity = await rig.ask({ op: 'activity' });
    expect(activity).toMatchObject({ value: { lastInjectedAt: rig.now(), cursor: { x: 10 } } });
  });

  it.each([-600_000, 600_000])(
    'L23 AC 36: knows a click of its own after the clock was set by %d ms',
    async (step) => {
      const rig = await ready();
      const click = { op: 'click', at: { x: 5, y: 6 }, button: 'left', count: 1 };
      await rig.ask(click);
      const before = rig.now();
      rig.setWall(rig.now() + step);
      // The page told the time of the click before or after the change.
      expect(await injected(rig, before + 5)).toMatchObject({ injected: true });
      expect(await injected(rig, rig.now() + 5)).toMatchObject({ injected: true });
      rig.advance(500);
      expect(await injected(rig, rig.now())).toMatchObject({ injected: false });
      // The Core counts back from its own time.
      const activity = await rig.ask({ op: 'activity' });
      expect(activity).toMatchObject({ value: { lastInjectedAt: rig.now() - 500 } });
    },
  );

  it('keeps a bounded number of times', async () => {
    const rig = await ready();
    const first = rig.now();
    for (let i = 0; i < 600; i += 1) {
      rig.advance(1_000);
      await rig.ask({ op: 'click', at: { x: 5, y: 6 }, button: 'left', count: 1 });
    }
    expect(await injected(rig, first + 1_000)).toMatchObject({ injected: false });
    expect(await injected(rig, rig.now())).toMatchObject({ injected: true });
  });
});

describe('the self-test', () => {
  const ask = async (rig: ReturnType<typeof driverRig>) => {
    rig.driver.fromMain({ type: 'selfTest', id: 3 });
    await settle();
    return rig.toMain.at(-1);
  };

  it('moves a step and back, and sees the difference', async () => {
    const rig = driverRig();
    expect(await ask(rig)).toEqual({ type: 'selfTest', id: 3, ok: true });
    expect(rig.state.at).toEqual({ x: 10, y: 10 });
  });

  it('L23 AC 25: finds an input that the system drops', async () => {
    const rig = driverRig();
    rig.state.dropped = true;
    expect(await ask(rig)).toEqual({ type: 'selfTest', id: 3, ok: false });
  });
});

describe('a Wayland session', () => {
  const stream = { widthPx: 100, heightPx: 50, displayId: '0,0' };
  function wayland(opened: 'refused' | 'given', works: boolean | Error = true) {
    const tokens: unknown[] = [];
    const fake = fakeDevice();
    const rig = driverRig({
      wayland: {
        works: async () => {
          if (works instanceof Error) throw works;
          return works;
        },
      },
      open: async (_backend, token) => {
        tokens.push(token);
        return opened === 'refused' ? null : { device: fake.device, restoreToken: 'new', stream };
      },
    });
    rig.windows(null);
    const open = () => rig.ask({ op: 'open', backend: 'wayland-portal', restoreToken: 'old' });
    return { ...rig, calls: fake.calls, tokens, open };
  }

  it('gives the new token once, and the stream', async () => {
    const rig = wayland('given');
    expect(await rig.open()).toMatchObject({ value: { restoreToken: 'new', stream } });
    expect(await rig.open()).toMatchObject({ ok: true, value: { stream } });
    expect(JSON.stringify(rig.replies.at(-1))).not.toContain('new');
    expect(rig.tokens).toEqual(['old']);
  });

  it('answers a no without a stream, does nothing after it, and can ask again', async () => {
    const rig = wayland('refused');
    expect(await rig.open()).toEqual({ id: 1, ok: true, value: {} });
    expect(await rig.ask({ op: 'key', chord: ['a'] })).toMatchObject(
      refused('computer.driver_failed'),
    );
    await rig.open();
    expect(rig.tokens).toEqual(['old', 'old']);
  });

  it('lets go without opening anything, and asks the desktop for the self-test', async () => {
    for (const works of [true, false]) {
      const rig = wayland('given', works);
      rig.driver.fromMain({ type: 'releaseAll' });
      rig.driver.fromMain({ type: 'selfTest', id: 4 });
      await settle();
      expect(rig.toMain).toEqual([{ type: 'released' }, { type: 'selfTest', id: 4, ok: works }]);
      expect(rig.tokens).toEqual([]);
    }
  });

  it('L23 §5.4: only a refusal is a no, and after another error main gets no answer', async () => {
    const no = wayland('given', new DriverRefusal('computer.unsupported'));
    no.driver.fromMain({ type: 'selfTest', id: 4 });
    const silent = wayland('given', new Error('koda.no_answer'));
    silent.driver.fromMain({ type: 'selfTest', id: 4 });
    await settle();
    expect(no.toMain).toEqual([{ type: 'selfTest', id: 4, ok: false }]);
    expect(silent.toMain).toEqual([]);
  });

  it('fails an action whose events the desktop did not take', async () => {
    const fake = fakeDevice();
    const rig = driverRig({
      wayland: { works: async () => true },
      open: async () => ({
        device: { ...fake.device, settled: () => Promise.reject(new Error('typed text')) },
      }),
    });
    rig.windows(null);
    await rig.ask({ op: 'open', backend: 'wayland-portal' });
    const reply = await rig.ask({ op: 'type', text: 'hi', delayMs: 0 });
    expect(reply).toEqual({ id: 2, ok: false, code: 'computer.driver_failed' });
  });

  it.each([
    { op: 'click', at: { x: 5, y: 6 }, button: 'left', count: 1 },
    { op: 'down', at: { x: 5, y: 6 }, button: 'left' },
    { op: 'releaseAll' },
  ])('L23 AC 15: $op is injected until the desktop took it, however late', async (request) => {
    const fake = fakeDevice();
    let took = () => undefined as void;
    const rig = driverRig({
      wayland: { works: async () => true },
      open: async () => ({
        device: { ...fake.device, settled: () => new Promise((resolve) => (took = resolve)) },
      }),
    });
    rig.windows(null);
    await rig.ask({ op: 'open', backend: 'wayland-portal' });
    const before = rig.now();
    let id = 100;
    const injected = async (at: number) => {
      rig.driver.fromMain({ type: 'wasInjected', id: (id += 1), at });
      await settle();
      return rig.toMain.at(-1);
    };
    const answer = rig.ask(request);
    await settle();
    // The compositor is busy, and the click arrives between the answers of the portal.
    rig.advance(400);
    expect(await injected(rig.now())).toMatchObject({ injected: true });
    rig.advance(400);
    took();
    expect(await answer).toMatchObject(ok);
    const end = rig.now();
    rig.advance(5_000);
    for (const [at, was] of [
      [before - 101, false],
      [before + 400, true],
      [end + 100, true],
      [end + 101, false],
    ] as const)
      expect(await injected(at)).toMatchObject({ injected: was });
    expect(await rig.ask({ op: 'activity' })).toMatchObject({ value: { lastInjectedAt: end } });
  });
});
