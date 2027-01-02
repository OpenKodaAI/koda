import type { GuideAct, GuideView } from '@koda/contracts/desktop-ipc';
import type { OsPermission } from '@koda/contracts/views/permissions';
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeMainClock } from '../fake-core.test-support';
import type { Bundle } from './bundle';
import { createGuide, type GuideDeps, type GuideEvents } from './guide';
import type { SettingsSeen } from './settings-window';

const area = { x: 0, y: 0, width: 1440, height: 900 };
const box = { x: 100, y: 100, width: 715, height: 600 };
const installed: Bundle = { path: '/Applications/Koda.app', name: 'Koda', place: 'installed' };

function fixture(more: Partial<GuideDeps> = {}) {
  const clock = new FakeMainClock();
  const log: string[] = [];
  const has = new Set<OsPermission>();
  const state = {
    seen: { open: false, box: null } as SettingsSeen | undefined,
    bundle: installed,
    restart: false,
    view: undefined as GuideView | undefined,
    place: undefined as { x: number; y: number; width: number; height: number } | undefined,
    shown: false,
    windows: 0,
    opens: true,
  };
  let events: GuideEvents | undefined;
  const guide = createGuide({
    clock,
    version: '26.1',
    bundleId: 'dev.koda.app',
    bundle: () => state.bundle,
    icon: () => Promise.resolve('data:,'),
    look: () => ({ locale: 'en', theme: 'dark', still: false }),
    watched: (kind) => kind !== 'localNetwork',
    given: (kind) => Promise.resolve(has.has(kind)),
    needsRestart: (kind) => kind === 'screen' && state.restart,
    register: (kind) => void log.push(`register ${kind}`),
    openUrl(url) {
      log.push(`open ${url.split('?')[1]}`);
      return state.opens ? Promise.resolve() : Promise.reject(new Error('no page'));
    },
    settings: () => state.seen,
    areas: () => [area],
    fallback: () => area,
    window(next) {
      events = next;
      state.windows++;
      return {
        show: (view) => void (state.view = view),
        place: (next) => void (state.place = next),
        resize: (height) => void (state.place = { ...(state.place ?? area), height }),
        reveal: () => void (state.shown = true),
        hide: () => void (state.shown = false),
        drag: (path) => void log.push(`drag ${path}`),
        close() {
          state.windows--;
          state.shown = false;
        },
      };
    },
    finder: (path) => void log.push(`finder ${path}`),
    focusKoda: () => void log.push('focus'),
    changed: () => void log.push('changed'),
    restart: () => void log.push('restart'),
    move: () => void log.push('move'),
    ...more,
  });
  /** Time, and the answers that come meanwhile. */
  const pass = async (ms: number) => {
    for (let left = ms; left >= 0; left -= 100) {
      clock.advance(Math.min(left, 100));
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
    }
  };
  const start = async (...kinds: OsPermission[]) => {
    const opened = await guide.start(kinds.map((kind) => ({ kind, stale: false })));
    events?.height(280);
    return opened;
  };
  const act = async (what: GuideAct) => {
    events?.act(what);
    await pass(0);
  };
  return { clock, log, has, state, guide, pass, start, act, events: () => events };
}

let t: ReturnType<typeof fixture>;
beforeEach(() => {
  t = fixture();
});

describe('beside the settings', () => {
  it('opens the page and waits for its window before it shows itself', async () => {
    expect(await t.start('accessibility')).toBe(true);
    expect(t.log).toEqual(['open Privacy_Accessibility']);
    expect(t.state.shown).toBe(false);
    t.state.seen = { open: true, box };
    await t.pass(100);
    expect(t.state).toMatchObject({ shown: true, place: { x: 817, height: 280 } });
    expect(t.state.view).toMatchObject({ phase: 'ask', way: 'drag', side: 'left' });
  });

  it('follows the window, until the person moves the guide', async () => {
    t.state.seen = { open: true, box };
    await t.start('accessibility');
    await t.pass(100);
    t.state.seen = { open: true, box: { ...box, x: 50 } };
    await t.pass(200);
    expect(t.state.place?.x).toBe(767);
    t.events()?.moved();
    t.state.seen = { open: true, box };
    await t.pass(200);
    expect(t.state.place?.x).toBe(767);
    t.events()?.height(300);
    expect(t.state.place).toMatchObject({ x: 767, height: 300 });
  });

  it('hides with the settings and ends with them', async () => {
    t.state.seen = { open: true, box };
    await t.start('accessibility');
    await t.pass(200);
    t.state.seen = { open: true, box: null };
    await t.pass(1_000);
    expect(t.state).toMatchObject({ shown: false, windows: 1 });
    t.state.seen = { open: true, box };
    await t.pass(200);
    expect(t.state.shown).toBe(true);
    t.state.seen = { open: false, box: null };
    await t.pass(2_000);
    expect(t.guide.open).toBe(false);
    // Nothing was given, so Koda does not come to the front.
    expect(t.log).not.toContain('focus');
  });

  it('stands at the edge of the screen when nobody can look at windows', async () => {
    t.state.seen = undefined;
    await t.start('accessibility');
    await t.pass(1_000);
    expect(t.state.shown).toBe(false);
    await t.pass(600);
    expect(t.state).toMatchObject({ shown: true, place: { x: 1440 - 360 - 2 } });
  });

  it('closes when no page of the settings opens', async () => {
    t.state.opens = false;
    expect(await t.start('accessibility')).toBe(false);
    expect(t.log).toHaveLength(2);
    expect(t.guide.open).toBe(false);
  });
});

describe('the sequence', () => {
  beforeEach(() => {
    t.state.seen = { open: true, box };
  });

  it('celebrates, goes to the next one, and brings Koda back', async () => {
    await t.start('accessibility', 'screen');
    expect(t.state.view?.steps).toMatchObject({ at: 1, of: 2 });
    t.has.add('accessibility');
    await t.pass(800);
    expect(t.state.view?.phase).toBe('given');
    expect(t.log).toContain('changed');
    await t.pass(1_700);
    expect(t.log).toContain('open Privacy_ScreenCapture');
    expect(t.state.view).toMatchObject({ phase: 'ask', steps: { at: 2, of: 2 } });
    t.has.add('screen');
    await t.pass(2_100);
    expect(t.state.view?.phase).toBe('given');
    await t.pass(1_700);
    expect(t.log.at(-1)).toBe('focus');
    expect(t.guide.open).toBe(false);
  });

  it('passes over a step that is done meanwhile', async () => {
    await t.start('accessibility', 'screen');
    t.has.add('screen');
    await t.act('skip');
    expect(t.guide.open).toBe(false);
    expect(t.log).not.toContain('open Privacy_ScreenCapture');
  });

  it('skips one step, and the last skip ends it', async () => {
    await t.start('accessibility', 'screen');
    await t.act('skip');
    expect(t.state.view?.steps).toMatchObject({ at: 2 });
    await t.act('skip');
    expect(t.guide.open).toBe(false);
    expect(t.log).not.toContain('focus');
  });

  it('offers a restart only when the permission needs one', async () => {
    t.state.restart = true;
    await t.start('screen');
    t.has.add('screen');
    await t.pass(4_000);
    expect(t.state.view?.phase).toBe('restart');
    expect(t.log).not.toContain('restart');
    await t.act('restart');
    expect(t.log.at(-1)).toBe('restart');
    expect(t.guide.open).toBe(false);
  });

  it('counts a permission given in the same moment as the settings close', async () => {
    await t.start('accessibility');
    await t.pass(100);
    t.clock.advance(600);
    await Promise.resolve();
    t.has.add('accessibility');
    t.state.seen = { open: false, box: null };
    await t.pass(1_400);
    expect(t.state.view?.phase).toBe('given');
  });
});

describe('a grant that does not work', () => {
  it('has to go away first, and then come back', async () => {
    t.state.seen = { open: true, box };
    t.has.add('accessibility');
    await t.guide.start([{ kind: 'accessibility', stale: true }]);
    t.events()?.height(280);
    await t.pass(3_000);
    expect(t.state.view?.phase).toBe('ask');
    t.has.delete('accessibility');
    await t.pass(800);
    t.has.add('accessibility');
    await t.pass(800);
    expect(t.state.view?.phase).toBe('given');
  });
});

describe('the app itself', () => {
  beforeEach(() => {
    t.state.seen = { open: true, box };
  });

  it('carries only the app that runs', async () => {
    await t.start('accessibility');
    await t.act('drag');
    await t.act('finder');
    expect(t.log.slice(1)).toEqual([
      'drag /Applications/Koda.app',
      'finder /Applications/Koda.app',
    ]);
  });

  it('drags nothing to a page that takes no app', async () => {
    await t.start('microphone');
    await t.act('drag');
    await t.act('finder');
    expect(t.log).toEqual(['open Privacy_Microphone']);
  });

  it.each(['image', 'copy'] as const)('asks for a move first (%s)', async (place) => {
    t.state.bundle = { ...installed, place };
    await t.start('accessibility');
    expect(t.state.view?.phase).toBe('move');
    expect(t.state.shown).toBe(true);
    expect(t.log).toEqual([]);
    // A page cannot pretend to be in another state.
    await t.act('drag');
    await t.act('restart');
    expect(t.log).toEqual([]);
    await t.act('move');
    expect(t.log).toEqual(['move']);
  });

  it('needs no move for a switch', async () => {
    t.state.bundle = { ...installed, place: 'image' };
    await t.start('microphone');
    expect(t.state.view?.phase).toBe('ask');
  });

  it('asks macOS first where the list takes no drag', async () => {
    const next = fixture({ version: '27.3' });
    await next.start('accessibility');
    expect(next.log).toEqual(['register accessibility', 'open Privacy_Accessibility']);
    expect(next.state.view?.way).toBe('add');
  });

  it('still carries the app there, for a list that takes the drag after all', async () => {
    const next = fixture({ version: '27.3' });
    next.state.seen = { open: true, box };
    await next.start('screen');
    await next.act('drag');
    expect(next.log).toContain('drag /Applications/Koda.app');
    next.has.add('screen');
    await next.pass(2_500);
    expect(next.state.view?.phase).toBe('given');
  });
});

describe('what nobody can see', () => {
  it('goes on when the person says so', async () => {
    t.state.seen = { open: true, box };
    await t.start('localNetwork');
    await t.act('done');
    expect(t.log).toEqual(['open Privacy_LocalNetwork', 'changed', 'focus']);
    expect(t.guide.open).toBe(false);
  });

  it('takes no such word where Koda sees it', async () => {
    t.state.seen = { open: true, box };
    await t.start('accessibility');
    await t.act('done');
    expect(t.guide.open).toBe(true);
    expect(t.log).not.toContain('changed');
  });
});

it('has one window at a time, and forgets one that broke', async () => {
  await t.start('accessibility');
  await t.start('screen');
  expect(t.state.windows).toBe(1);
  t.events()?.gone();
  expect(t.guide.open).toBe(false);
  await t.pass(5_000);
  expect(t.log.filter((line) => line.startsWith('open'))).toHaveLength(2);
});

it('closes at the word of the person', async () => {
  await t.start('accessibility');
  await t.act('close');
  expect(t.state.windows).toBe(0);
  t.has.add('accessibility');
  await t.pass(5_000);
  expect(t.log).not.toContain('focus');
});
