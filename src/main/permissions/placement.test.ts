import { expect, it } from 'vitest';
import { areaOf, GUIDE_WIDTH, placeGuide } from './placement';

const main = { x: 0, y: 25, width: 1440, height: 815 };
const second = { x: 1440, y: 0, width: 1920, height: 1080 };
const place = (settings: Parameters<typeof placeGuide>[0]['settings'], height = 300) =>
  placeGuide({ settings, areas: [main, second], fallback: main, height });

it('stands on the right of the settings, where the lists are', () => {
  const { box, side } = place({ x: 200, y: 100, width: 715, height: 600 });
  expect(side).toBe('left');
  expect(box).toEqual({ x: 917, y: 250, width: GUIDE_WIDTH, height: 300 });
});

it('goes to the left when the right has no room', () => {
  const { box, side } = place({ x: 700, y: 100, width: 715, height: 600 });
  expect(side).toBe('right');
  expect(box.x + box.width).toBe(700 - 2);
});

it('covers only the sidebar of settings that fill the screen', () => {
  const settings = { x: 20, y: 25, width: 1400, height: 815 };
  const { box, side } = place(settings);
  expect(side).toBe('right');
  expect(box.x).toBe(2);
  expect(box.x + box.width).toBeLessThanOrEqual(settings.x + GUIDE_WIDTH);
  expect(box.y + box.height).toBeLessThanOrEqual(main.y + main.height);
});

it('follows the settings to another screen', () => {
  const { box } = place({ x: 1600, y: 200, width: 715, height: 600 });
  expect(box.x).toBe(1600 + 715 + 2);
  expect(areaOf({ x: 1300, y: 100, width: 715, height: 600 }, [main, second])).toBe(second);
  expect(areaOf({ x: -900, y: 0, width: 100, height: 100 }, [main, second])).toBeUndefined();
});

it('stays inside the screen near its edges', () => {
  for (const y of [-400, 25, 700, 1_400]) {
    const { box } = place({ x: 200, y, width: 715, height: 500 }, 400);
    expect(box.y).toBeGreaterThanOrEqual(main.y);
    expect(box.y + box.height).toBeLessThanOrEqual(main.y + main.height);
  }
});

it('stands at the right edge when nobody can see the settings', () => {
  const { box, side } = place(null);
  expect(side).toBe('left');
  expect(box.x + box.width).toBe(1440 - 2);
});

it('is never taller than the screen', () => {
  const small = { x: 0, y: 0, width: 800, height: 400 };
  const { box } = placeGuide({ settings: null, areas: [small], fallback: small, height: 5_000 });
  expect(box.height).toBe(400 - 4);
});
