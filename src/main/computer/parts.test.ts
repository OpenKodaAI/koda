import { describe, expect, it, vi } from 'vitest';
import { FakeMainClock } from '../fake-core.test-support';
import { mainStrings } from '../strings';
import { killBrowser } from './browsers';
import { createCapture, type ScreenSource } from './capture';
import { describeDisplays } from './displays';
import { nativeDialog, nativeDialogOpen, onNativeDialog } from './native-dialogs';
import { windowFacts } from './own-windows';
import { createPermissions, type PermissionSystem } from './permissions';
import { panelBox } from './placement';
import { createSelfTest, isUniform } from './self-test';
import { computerRig, DISPLAY, picture, settle } from './testing';
import { computerText, shownKeys, WordsRequestSchema } from './words';

const SIZE = { widthPx: 8, heightPx: 4 };
const TIMEOUT = { code: 'computer.capture_timeout' };

describe('a picture of the screen', () => {
  const setup = (source: Partial<ScreenSource>) => {
    const clock = new FakeMainClock();
    const all: ScreenSource = {
      displayIds: () => ['1', '2'],
      shots: async (size) => [picture(size, 1, false, '1'), picture(size, 2, false, '2')],
      ...source,
    };
    return { clock, capture: createCapture(all, clock) };
  };

  it('has the size that was asked for and shows the screen that was asked for', async () => {
    const frame = await setup({}).capture('2', SIZE);
    expect(frame).toMatchObject(SIZE);
    expect(frame.bitmap.byteLength).toBe(128);
    expect(frame.bitmap[0]).toBe(2);
  });

  it('corrects a rounded side and refuses another shape', async () => {
    const shots = (widthPx: number) => async () => [
      picture({ widthPx, heightPx: 4 }, 1, false, '1'),
    ];
    expect(await setup({ shots: shots(7) }).capture('1', SIZE)).toMatchObject(SIZE);
    await expect(setup({ shots: shots(4) }).capture('1', SIZE)).rejects.toMatchObject(TIMEOUT);
  });

  it('fails for a screen that left, before or during the picture', async () => {
    const { capture } = setup({});
    await expect(capture('3', SIZE)).rejects.toMatchObject(TIMEOUT);
    let ids = ['1', '2'];
    const left = setup({
      displayIds: () => ids,
      shots: async (size) => {
        ids = ['1'];
        return [picture(size, 1, false, '2')];
      },
    });
    await expect(left.capture('2', SIZE)).rejects.toMatchObject(TIMEOUT);
  });

  it('never takes a picture without a name for one of two screens', async () => {
    const shots: ScreenSource['shots'] = async (size) => [picture(size, 1, false, '')];
    await expect(setup({ shots }).capture('1', SIZE)).rejects.toMatchObject(TIMEOUT);
    const one = setup({ shots, displayIds: () => ['1'] });
    expect(await one.capture('1', SIZE)).toMatchObject(SIZE);
  });

  it('answers in time when the system does not, and hides its error', async () => {
    const { clock, capture } = setup({ shots: () => new Promise(() => undefined) });
    const frame = capture('1', SIZE);
    await settle();
    clock.advance(950);
    await expect(frame).rejects.toMatchObject(TIMEOUT);
    const broken = setup({ shots: () => Promise.reject(new Error('canary')) });
    await expect(broken.capture('1', SIZE)).rejects.toMatchObject(TIMEOUT);
  });
});

describe('the self-test', () => {
  const run = (color: number, marked: (marks: number) => boolean, input?: boolean | null) => {
    let marks = 0;
    const test = createSelfTest({
      primary: () => DISPLAY,
      capture: async () => ({
        ...SIZE,
        bitmap: picture(SIZE, color, marked(marks)).pixels() as Uint8Array<ArrayBuffer>,
      }),
      mark: async () => {
        marks += 1;
        return () => void (marks -= 1);
      },
      input: async () => input ?? null,
    });
    return { test, marks: () => marks };
  };

  it('L23 AC 25: a frame that never shows the mark is blank', async () => {
    for (const color of [0, 0xff000000]) {
      const { test, marks } = run(color, () => false);
      expect(await test('capture')).toEqual({ ok: false, reason: 'blank_frame' });
      expect(marks()).toBe(0);
    }
  });

  it('L23 AC 25: a black wallpaper is not a blank frame', async () => {
    const { test, marks } = run(0xff000000, (count) => count > 0);
    expect(await test('capture')).toEqual({ ok: true });
    expect(marks()).toBe(0);
    expect(await run(0xff102030, () => true).test('capture')).toEqual({ ok: true });
  });

  it('L23 AC 25: tells dropped input from a driver that does not start', async () => {
    const input = (answer: boolean | null) => run(0, () => false, answer).test('input');
    expect(await input(true)).toEqual({ ok: true });
    expect(await input(false)).toEqual({ ok: false, reason: 'input_dropped' });
    expect(await input(null)).toEqual({ ok: false, reason: 'driver_unavailable' });
  });

  it('leaves no driver behind', async () => {
    const t = computerRig();
    expect(await t.call['computer.selfTest']({ kind: 'input' })).toEqual({ ok: true });
    expect(t.drivers.map(({ killed }) => killed)).toEqual([true]);
    await t.live();
    expect(await t.call['computer.selfTest']({ kind: 'input' })).toEqual({ ok: true });
    expect(t.drivers.at(-1)?.killed).toBe(false);
  });

  it('reads a bitmap that does not start at a whole word', () => {
    const bytes = new Uint8Array(17).fill(7);
    expect(isUniform(bytes.subarray(1))).toBe(true);
    bytes[16] = 8;
    expect(isUniform(bytes.subarray(1))).toBe(false);
  });
});

describe('displays', () => {
  const native = {
    id: 5,
    label: 'Right',
    scaleFactor: 2,
    bounds: { x: 1000, y: 0, width: 800, height: 600 },
  };
  it('are in points on macOS and in pixels elsewhere', () => {
    expect(describeDisplays([native], 5, { platform: 'darwin' })[0]).toMatchObject({
      id: '5',
      primary: true,
      x: 1000,
      widthPx: 1600,
      heightPx: 1200,
      scale: 2,
    });
    const toPixels = () => ({ x: 1920, y: 0, width: 1600, height: 1200 });
    expect(describeDisplays([native], 1, { platform: 'win32', toPixels })[0]).toMatchObject({
      primary: false,
      x: 1920,
      widthPx: 1600,
      heightPx: 1200,
    });
  });
});

describe('the windows of Koda', () => {
  const window = (visible: boolean, focused: boolean, x: number) => ({
    visible: () => visible,
    focused: () => focused,
    bounds: () => ({ x, y: 0, width: 10, height: 10 }),
  });
  const base = {
    displays: [{ x: 0, y: 0, width: 100, height: 100 }],
    located: true,
    unlocated: false,
    toDriver: (box: { x: number; y: number; width: number; height: number }) => ({
      ...box,
      x: box.x * 2,
    }),
  };

  it('L23 AC 17: every window that shows is named, in the unit of the driver', () => {
    const windows = [window(true, false, 5), window(false, true, 7), window(true, true, 9)];
    expect(windowFacts({ ...base, windows })).toEqual({
      bounds: [
        { x: 10, y: 0, width: 10, height: 10 },
        { x: 18, y: 0, width: 10, height: 10 },
      ],
      focused: true,
    });
    expect(windowFacts({ ...base, windows: windows.slice(0, 2) }).focused).toBe(false);
  });

  it('L23 AC 17: a dialog of the system closes the whole screen to the driver', () => {
    const facts = windowFacts({ ...base, windows: [], unlocated: true });
    expect(facts).toEqual({ bounds: base.displays, focused: true });
  });

  it('L23 AC 17: Wayland names no place', () => {
    const windows = [window(true, true, 5)];
    expect(windowFacts({ ...base, windows, located: false })).toEqual({
      bounds: null,
      focused: true,
    });
  });

  it('a native dialog counts from before it opens until it is answered, or fails', async () => {
    const seen: boolean[] = [];
    const off = onNativeDialog(() => seen.push(nativeDialogOpen()));
    await nativeDialog(async () => seen.push(nativeDialogOpen()));
    await nativeDialog(() => Promise.reject(new Error('no'))).catch(() => undefined);
    off();
    expect(seen).toEqual([true, true, false, true, false]);
  });
});

describe('permissions', () => {
  const system = (over: Partial<PermissionSystem> = {}) => {
    const urls: string[] = [];
    const all: PermissionSystem = {
      platform: 'darwin',
      screen: () => 'denied',
      accessibility: () => true,
      askScreen: () => Promise.reject(new Error('denied')),
      askAccessibility: () => undefined,
      openSettings: async (url) => void urls.push(url),
      ...over,
    };
    return { urls, permissions: createPermissions(all) };
  };

  it('says what macOS says, and nothing it does not know', () => {
    expect(system().permissions.read()).toEqual({ screen: 'denied', accessibility: 'granted' });
    const odd = system({ screen: () => 'unknown', accessibility: () => false });
    expect(odd.permissions.read()).toEqual({ screen: 'not-determined', accessibility: 'denied' });
    expect(system({ platform: 'win32' }).permissions.read()).toEqual({
      screen: 'unsupported',
      accessibility: 'unsupported',
    });
  });

  it('opens the right page of the settings', async () => {
    const { urls, permissions } = system();
    expect(await permissions.request('screen')).toEqual({
      openedSettings: true,
      relaunchRequired: true,
    });
    expect(await permissions.request('accessibility')).toEqual({
      openedSettings: true,
      relaunchRequired: false,
    });
    expect(urls.map((url) => url.split('?')[1])).toEqual([
      'Privacy_ScreenCapture',
      'Privacy_Accessibility',
    ]);
    const other = system({ platform: 'linux' });
    expect(await other.permissions.request('screen')).toEqual({
      openedSettings: false,
      relaunchRequired: false,
    });
    expect(other.urls).toEqual([]);
  });
});

describe('words', () => {
  it('come from the files of the app in both languages', () => {
    const en = mainStrings('en');
    const pt = mainStrings('pt-BR');
    expect(computerText(en, 'pending.approval.memory.write')).toBe('Save a memory?');
    expect(computerText(en, 'pending.approval.tool', { tool: 'x' })).toBe('Allow x?');
    for (const key of ['computer.desktop.stop', 'pending.option.deny', 'guardrails.reason.killed'])
      for (const strings of [en, pt]) expect(computerText(strings, key)).toBeTruthy();
    expect(computerText(pt, 'pending.option.deny')).not.toBe(
      computerText(en, 'pending.option.deny'),
    );
    // What the Core says about the action that runs (`core/computer/session/screen.ts`).
    for (const kind of ['observe', 'pointer', 'keyboard', 'system']) {
      const [one, other] = [en, pt].map((strings) =>
        computerText(strings, `computer.desktop.action.${kind}`),
      );
      expect(one).toBeTruthy();
      expect(other).toBeTruthy();
      expect(one).not.toBe(other);
    }
    for (const key of ['nope', 'pending', '__proto__.x', 'pending.constructor.name'])
      expect(computerText(en, key)).toBeNull();
    expect(WordsRequestSchema.safeParse([{ key: 'a', html: 'x' }]).success).toBe(false);
  });

  it('names the keys as the keyboard does', () => {
    expect(shownKeys('Control+Alt+CommandOrControl+K', 'darwin')).toBe(
      'Control + Option + Command + K',
    );
    expect(shownKeys('CommandOrControl+Shift+S', 'linux')).toBe('Control + Shift + S');
  });
});

describe('places', () => {
  it('keeps the panel on a small screen and away from the pointer', () => {
    const area = { x: 100, y: 50, width: 300, height: 200 };
    const box = panelBox(area, { x: 390, y: 240 }, 900);
    expect(box.x).toBe(116);
    expect(box.width).toBe(268);
    expect(box.height).toBe(168);
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
  });
});

describe('the end of a browser', () => {
  it.skipIf(process.platform === 'win32')('never signals a group that is not its own', () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    killBrowser(500, 500);
    killBrowser(501, null);
    killBrowser(1, 1);
    killBrowser(1, 0);
    killBrowser(0, null);
    expect(kill.mock.calls).toEqual([
      [-500, 'SIGKILL'],
      [501, 'SIGKILL'],
    ]);
    kill.mockRestore();
  });
});
