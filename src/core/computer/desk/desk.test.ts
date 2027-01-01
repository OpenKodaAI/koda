import { describe, expect, it, vi } from 'vitest';
import { testKernel } from '../../kernel/testing';
import { createDeskWatch, type DeskActivity } from './person';
import { qoiLimit, readQoi } from './qoi';
import { file, ops, READY, rig, usual } from './testing';

/** What the Core makes of a `koda-desk` (L23 §5.11). The real program: `test/helpers`. */

const FAILED = { code: 'computer.driver_failed' };
const settled = () => new Promise((done) => setImmediate(done));

describe('a picture of koda-desk', () => {
  it('is read pixel for pixel, in every form that a pixel can have', () => {
    const picture = file(
      ...([4, 2] as const),
      ...[0xfe, 10, 20, 30], // a color
      ...[0x40 | (3 << 4) | (2 << 2) | 1], // one more red, one less blue
      ...[0x80 | 42, (8 << 4) | 8], // ten more of each
      ...[0xc0 | 1], // the same, twice
      ...[0x00 | ((10 * 3 + 20 * 5 + 30 * 7 + 255 * 11) & 63)], // the first one again
      ...[0xff, 1, 2, 3, 9], // a color that says how much one sees through it
      ...[0xc0], // the same, once
    );
    const pixels = readQoi(picture, 4, 2);
    const rgb = Array.from({ length: 8 }, (_, at) => [...pixels.subarray(at * 4, at * 4 + 4)]);
    const first = [30, 20, 10, 255];
    const third = [39, 30, 21, 255];
    expect(rgb).toEqual([
      ...[first, [29, 20, 11, 255], third, third, third],
      ...[first, [3, 2, 1, 255], [3, 2, 1, 255]],
    ]);
  });

  it('is refused when it is short, has another size or is something else', () => {
    const good = file(2, 2, 0xfe, 1, 2, 3, 0xc2);
    expect(readQoi(good, 2, 2)).toHaveLength(16);
    const wrong: [Uint8Array, number, number][] = [
      ...([
        [good, 2, 3],
        [good, 3, 2],
        [good.subarray(0, 12), 2, 2],
        [new Uint8Array(0), 2, 2],
        [Uint8Array.from([0xff, 0xd8, ...good.subarray(2)]), 2, 2],
      ] as [Uint8Array, number, number][]),
      // It says less than its size, in the middle of a color too.
      [file(2, 2, 0xfe, 1, 2, 3), 2, 2],
      [file(2, 2, 0xfe, 1, 2, 3, 0xc1, 0xfe), 200, 2],
    ];
    for (const [bytes, width, height] of wrong)
      expect(() => readQoi(bytes, width, height)).toThrow(expect.objectContaining(FAILED));
    expect(qoiLimit(2, 2)).toBeGreaterThanOrEqual(good.length);
  });
});

describe('the line to koda-desk', () => {
  it('starts it at the first question and asks in whole pixels', async () => {
    const { host, asked, open } = rig(usual);
    expect(open).not.toHaveBeenCalled();
    const { displays } = await host.call('computer.displays', {});
    expect(displays).toEqual([
      ...[{ id: 'DP-1', label: 'DP-1', primary: true, x: 0, y: 0, widthPx: 2, heightPx: 2 }].map(
        (one) => ({ ...one, scale: 1 }),
      ),
    ]);
    const driver = await host.driver('koda-desk', displays[0]!);
    await driver.click({ x: 1.6, y: 0.4 }, 'left', 1);
    expect(asked.at(-1)).toMatchObject({ op: 'click', at: { x: 2, y: 0 }, button: 'left' });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('is not disturbed by what the shell of a host says before it', async () => {
    const { host } = rig(usual, `Welcome to studio!\n{"id":1,"ok":true}\n{"a":\n${READY}`);
    await expect(host.call('computer.displays', {})).resolves.toMatchObject({
      displays: [{ id: 'DP-1' }],
    });
  });

  it('gives a picture that came in pieces, and refuses a bigger one than was asked for', async () => {
    const good = file(2, 2, 0xfe, 1, 2, 3, 0xc2);
    let answer = good;
    const { host, last, asked } = rig(({ op }) =>
      op === 'capture' ? answer : usual({ id: 0, op }),
    );
    const shot = () =>
      host.call('computer.capture', { displayId: 'DP-1', size: { widthPx: 2, heightPx: 2 } });
    expect((await shot()).bitmap).toHaveLength(16);
    // The next line is a line again.
    await host.call('computer.displays', {});
    expect(ops(asked)).toEqual(['capture', 'displays']);
    answer = new Uint8Array(1_000_000);
    await expect(shot()).rejects.toMatchObject(FAILED);
    expect(last().closed).toBe(true);
  });

  it('says that there is no screen, and tries again at the next question', async () => {
    const { host, open, last } = rig(usual, '{"event":"no-display","protocol":1}\n');
    const displays = () => host.call('computer.displays', {});
    await expect(displays()).rejects.toMatchObject({ code: 'computer.unsupported' });
    expect(last().closed).toBe(true);
    await expect(displays()).rejects.toMatchObject({ code: 'computer.unsupported' });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('does not wait for ever for its first line or for an answer', async () => {
    const mute = rig(undefined, '');
    const first = mute.host.call('computer.displays', {});
    const refused = expect(first).rejects.toMatchObject(FAILED);
    await settled();
    mute.clock.advance(15_000);
    await refused;
    expect(mute.last().closed).toBe(true);

    const hangs = rig(({ op }) => (op === 'show' ? null : undefined));
    await hangs.show();
    const asked = hangs.host.call('computer.displays', {});
    const over = expect(asked).rejects.toMatchObject(FAILED);
    await settled();
    hangs.clock.advance(10_000);
    await over;
    expect(hangs.last().closed).toBe(true);
    expect(hangs.lost).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['nonsense', 'nonsense\n'],
    ['an answer of another kind', '{"id":2,"ok":true,"value":[]}\n'],
    ['a line without an end', 'x'.repeat(70_000)],
    ['the end of its output', null],
  ])('L23 §5.7: is lost after %s, and lets nothing run on', async (_, said) => {
    const { host, last, lost, show } = rig(({ op }) => (op === 'show' ? null : undefined));
    await show();
    const asked = host.call('computer.displays', {});
    const over = expect(asked).rejects.toMatchObject(FAILED);
    await settled();
    if (said === null) last().out.end();
    else last().out.write(said);
    await over;
    expect(last().closed).toBe(true);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it('tells of a Stop on the sign and of other screens', async () => {
    const { host, last, show } = rig(usual);
    const [stopped, screens] = [vi.fn(), vi.fn()];
    host.onStopped(stopped);
    host.onDisplaysChanged(screens);
    await show();
    last().out.write('{"event":"stopped"}\n{"event":"displays"}\n');
    await settled();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(screens).toHaveBeenCalledTimes(1);
  });

  it('is there for as long as the sign is, and for a short look without one', async () => {
    const { host, last, clock, show, asked, lost } = rig(usual);
    await host.call('computer.displays', {});
    clock.advance(30_000);
    await settled();
    expect(last().closed).toBe(true);
    await show();
    expect(asked.at(-1)).toMatchObject({ op: 'show', agent: 'Ada', locale: 'pt-BR' });
    clock.advance(3_600_000);
    await settled();
    expect(last().closed).toBe(false);
    const update = (actionKey: string | null) =>
      host.call('computer.indicator.update', {
        ...{ sessionId: 'cus_00000000000000000000000000' as never, agentName: 'Ada', actionKey },
      });
    await update('computer.desktop.action.pointer');
    expect(asked.at(-1)).toMatchObject({ op: 'say', action: 'pointer' });
    await host.call('computer.indicator.hide', {
      sessionId: 'cus_00000000000000000000000000' as never,
    });
    await settled();
    expect(last().closed).toBe(true);
    // Its own end is no loss, and a sign that is away is not brought back by a late word.
    expect(lost).not.toHaveBeenCalled();
    const count = asked.length;
    await update(null);
    expect(asked).toHaveLength(count);
  });
});

describe('the person at the screen of a host', () => {
  const { signal } = new AbortController();
  function watched(first: Partial<DeskActivity> = {}) {
    const { clock } = testKernel();
    const now: DeskActivity = { cursor: { x: 5, y: 5 }, lastInjectedAt: null, personAt: null };
    Object.assign(now, first);
    const onPerson = vi.fn();
    const watch = createDeskWatch({
      ...{ clock, activity: () => Promise.resolve({ ...now }), scale: () => 1, onPerson },
    });
    return { clock, now, onPerson, watch };
  }

  it('L23 §5.7: is found by an input that is not of Koda, and told once', async () => {
    const { clock, now, onPerson, watch } = watched();
    await watch.reset();
    clock.advance(5_000);
    now.lastInjectedAt = clock.now();
    expect(await watch.touched(true, signal)).toBe(false);
    now.personAt = clock.monotonic();
    expect(await watch.touched(false, signal)).toBe(true);
    expect(await watch.interrupted()).toBe(true);
    expect(onPerson).toHaveBeenCalledTimes(1);
    // What they did before they gave it back is known.
    await watch.reset();
    expect(await watch.interrupted()).toBe(false);
  });

  it('L23 §5.7: is found by a pointer that is elsewhere, not by one that Koda moved', async () => {
    const { now, onPerson, watch } = watched();
    await watch.reset();
    await watch.acted({ x: 400, y: 400 });
    now.cursor = { x: 402, y: 401 };
    expect(await watch.touched(true, signal)).toBe(false);
    now.cursor = { x: 480, y: 400 };
    // A program can move it too, so a step that does not use the pointer does not mind.
    expect(await watch.touched(false, signal)).toBe(false);
    expect(await watch.touched(true, signal)).toBe(true);
    expect(onPerson).toHaveBeenCalledTimes(1);
  });
});
