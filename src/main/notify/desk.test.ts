import { describe, expect, it } from 'vitest';
import { FakeMainClock } from '../fake-core.test-support';
import { createBadge } from './badge';
import { BADGE_SIZE, badgeBitmap, badgeLabel } from './badge-image';
import {
  createPresenceReporter,
  REPORT_MS,
  routeOf,
  type PresenceMessage,
  type PresenceWindow,
} from './presence';

describe('the badge', () => {
  it('L25 AC 15: macOS and Linux count, and Windows draws an overlay on every new window', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const calls: string[] = [];
      const badge = createBadge({
        platform,
        setCount: (count) => calls.push(`count ${count.toString()}`) > 0,
        setOverlay: (count) => calls.push(`overlay ${count.toString()}`),
      });
      expect(badge.set(3)).toBe(true);
      badge.windowOpened();
      badge.set(0);
      expect(calls).toEqual(
        platform === 'win32' ? ['overlay 3', 'overlay 3', 'overlay 0'] : ['count 3', 'count 0'],
      );
    }
  });

  it('L25 §5.12: shows the number up to 9, then 9+', () => {
    expect([1, 9, 10, 500].map(badgeLabel)).toEqual(['1', '9', '9+', '9+']);
    const pictures = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => badgeBitmap(n).toString('base64'));
    expect(new Set(pictures).size).toBe(10);
    expect(badgeBitmap(11)).toEqual(badgeBitmap(10));
    const bitmap = badgeBitmap(1);
    expect(bitmap).toHaveLength(BADGE_SIZE * BADGE_SIZE * 4);
    // Outside the circle there is nothing; inside there is ink.
    expect([...bitmap.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    const white = (n: number) =>
      badgeBitmap(n)
        .toString('hex')
        .match(/.{8}/g)
        ?.filter((dot) => dot === 'ffffffff').length;
    // 8 dots of 4 × 4 points for a one, 13 for an eight.
    expect(white(1)).toBe(8 * 16);
    expect(white(8)).toBe(13 * 16);
  });
});

describe('presence', () => {
  const window = (id: string, focused: boolean, url: string | null): PresenceWindow => ({
    id,
    focused: () => focused,
    url: () => url,
  });
  function reporter(windows: PresenceWindow[]) {
    const clock = new FakeMainClock();
    const sent: PresenceMessage[] = [];
    const presence = createPresenceReporter({
      clock,
      idleSeconds: () => 40,
      windows: () => windows,
      post: (message) => sent.push(message),
    });
    return { clock, sent, presence };
  }

  it('L25 §5.10: reports focus, route and last input, and again every 15 s while focused', () => {
    const windows = [window('1', true, 'app://koda/index.html#/chat/cnv_1?message=msg_1')];
    const { clock, sent, presence } = reporter(windows);
    presence.changed();
    expect(sent).toEqual([
      {
        type: 'presence',
        windowId: '1',
        focused: true,
        visibleRoute: '/chat/cnv_1?message=msg_1',
        lastInputAt: new Date(clock.now() - 40_000).toISOString(),
      },
    ]);
    clock.advance(REPORT_MS);
    clock.advance(REPORT_MS);
    expect(sent).toHaveLength(3);
    windows[0] = window('1', false, null);
    presence.changed();
    expect(sent.at(-1)).toMatchObject({ focused: false, visibleRoute: null });
    clock.advance(REPORT_MS * 4);
    expect(sent).toHaveLength(4);
  });

  it('a closed window is no longer in use', () => {
    const { sent, presence } = reporter([]);
    presence.closed('7');
    expect(sent).toMatchObject([{ windowId: '7', focused: false, visibleRoute: null }]);
  });

  it('only a route of the app is a route', () => {
    expect(routeOf('app://koda/index.html')).toBeNull();
    expect(routeOf('app://koda/index.html#section')).toBeNull();
    expect(routeOf(`app://koda/#/${'a'.repeat(600)}`)).toBeNull();
    expect(routeOf('http://localhost:5173/#/inbox')).toBe('/inbox');
  });
});
