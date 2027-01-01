import { describe, expect, it } from 'vitest';
import { testKernel } from '../../kernel/testing';
import { createDeskPlatform } from './index';
import { file, ops, rig, SCREENS, usual, type Asked } from './testing';

/** What the Core makes of `koda-desk` on a Mac and on Windows (L23 §5.4, §5.11). */

const ONE_COLOR = file(4, 4, 0xfe, 9, 9, 9, 0xc0 | 14);
const PICTURE = file(4, 4, 0xfe, 9, 9, 9, 0xfe, 1, 2, 3, 0xc0 | 13);

function mac(more: Record<string, (asked: Asked) => unknown> = {}) {
  const made = rig(
    (asked) => {
      const { op } = asked;
      if (more[op]) return more[op](asked);
      if (op === 'displays') return [{ ...SCREENS[0], scale: 2 }];
      if (op === 'capture') return PICTURE;
      return usual(asked);
    },
    undefined,
    { asksPerson: true },
  );
  const platform = createDeskPlatform({
    ...{ clock: testKernel().clock, platform: 'darwin', open: made.open },
    ...{ locale: () => 'en', screen: () => true },
  });
  return { ...made, platform, questions: () => made.asked.filter(({ op }) => op === 'ask') };
}
const flags = (screen: string, accessibility: string) => () => ({ screen, accessibility });

type Answer = (asked: Asked) => unknown;
const STALE: [string, Answer, Answer, object][] = [
  ['one color', () => ONE_COLOR, () => true, { screen: 'stale', accessibility: 'granted' }],
  [
    'no picture',
    ({ id }: Asked) => `{"id":${id},"ok":false,"code":"computer.driver_failed"}\n`,
    () => true,
    { screen: 'stale', accessibility: 'granted' },
  ],
  ['no move', () => PICTURE, () => false, { screen: 'granted', accessibility: 'stale' }],
];

describe('a Mac at the other end of koda-desk', () => {
  it('L23 AC 32: never controls the screen when nobody is at it, and shows no black picture', async () => {
    const { host, last, open } = rig(usual, '{"event":"no-person","protocol":1}\n');
    const nobody = { code: 'computer.unattended_denied' };
    await expect(host.call('computer.displays', {})).rejects.toMatchObject(nobody);
    expect(last().closed).toBe(true);
    // The person can be back at the next call.
    await expect(host.call('computer.selfTest', { kind: 'capture' })).rejects.toMatchObject(nobody);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('L23 §5.11: has points for the pointer and pixels for a picture', async () => {
    let scale = 2;
    const { host } = mac({
      displays: () => [{ ...SCREENS[0], width: 1512, height: 982, scale }],
    });
    const size = async () => {
      const [one] = (await host.call('computer.displays', {})).displays;
      return [one?.widthPx, one?.heightPx, one?.scale];
    };
    expect(await size()).toEqual([3024, 1964, 2]);
    // 1.15 has no exact form in a computer, and the program cuts off what is no whole pixel.
    scale = 1.15;
    expect(await size()).toEqual([1738, 1129, 1.15]);
    scale = 40;
    await expect(host.call('computer.displays', {})).rejects.toMatchObject({
      code: 'computer.driver_failed',
    });
  });

  it('L23 §5.11: says which permission is missing and asks the person at the Mac once for each', async () => {
    let now = flags('denied', 'denied');
    const { platform, questions } = mac({ permissions: () => now(), selfTest: () => true });
    // A look at the settings puts nothing on the screen of somebody.
    expect(await platform.permissions({ test: false })).toEqual(flags('denied', 'denied')());
    expect(questions()).toEqual([]);
    await platform.permissions({ test: true });
    await platform.permissions({ test: true });
    expect(questions().map(({ permission }) => permission)).toEqual(['screen', 'accessibility']);
    now = flags('granted', 'granted');
    expect(await platform.permissions({ test: true })).toEqual(flags('granted', 'granted')());
    now = flags('denied', 'granted');
    expect(await platform.permissions({ test: true })).toMatchObject({ screen: 'denied' });
    expect(questions()).toHaveLength(2);
  });

  it.each(STALE)(
    'L23 AC 25: a permission of another version of the program shows as %s and is stale',
    async (_, capture, selfTest, expected) => {
      const { platform } = mac({
        ...{ permissions: flags('granted', 'granted'), capture, selfTest },
        displays: () => [{ ...SCREENS[0], width: 4, height: 4 }],
      });
      expect(await platform.permissions({ test: true })).toEqual(expected);
      // It stays so until a test passes.
      expect(await platform.permissions({ test: false })).toEqual(expected);
    },
  );

  it('does not move the pointer for a test while an agent works there', async () => {
    const { platform, asked } = mac({ permissions: flags('granted', 'granted') });
    await platform.host.call('computer.indicator.show', {
      ...{ sessionId: 'cus_00000000000000000000000000' as never, displayId: 'DP-1' },
      ...{ agentName: 'Ada', actionKey: null },
    });
    await platform.permissions({ test: true });
    expect(ops(asked)).toEqual(['show', 'permissions']);
  });

  it('asks nothing of a system without such permissions', async () => {
    const { host, open } = rig(usual);
    expect(await host.call('computer.permissions', {})).toEqual({
      ...{ screen: 'unsupported', accessibility: 'unsupported' },
    });
    await expect(host.call('computer.requestPermission', { kind: 'screen' })).rejects.toMatchObject(
      {
        code: 'computer.unsupported',
      },
    );
    expect(open).not.toHaveBeenCalled();
  });
});
