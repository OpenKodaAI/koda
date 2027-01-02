import type { Box } from '../computer/own-windows';

/** With the see-through edge around the card, which holds its shadow. */
export const GUIDE_WIDTH = 360;
const HEIGHT = { min: 160, max: 620 } as const;
/** Between the two windows, and to the edge of the screen. */
const GAP = 2;
/** The list of pages in System Settings. Over it the guide hides nothing that the person needs. */
const SIDEBAR = 200;

export interface Placed {
  box: Box;
  /** Where the settings are, as seen from the guide: the arrow points there. */
  side: 'left' | 'right';
}

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** The screen with the largest part of a window. */
export function areaOf(window: Box, areas: readonly Box[]): Box | undefined {
  const best = areas.reduce<Box | undefined>(
    (found, area) => (found && overlap(window, found) >= overlap(window, area) ? found : area),
    undefined,
  );
  return best && overlap(window, best) > 0 ? best : undefined;
}

/**
 * Beside System Settings: on the right, where its lists are, else on the left. A window as wide as
 * the screen leaves no room, so the guide goes over its sidebar. Without a window to look at, it
 * stands at the right edge of `fallback`. All boxes are in the unit of Electron.
 */
export function placeGuide(input: {
  settings: Box | null;
  areas: readonly Box[];
  fallback: Box;
  height: number;
}): Placed {
  const { settings } = input;
  const area = (settings && areaOf(settings, input.areas)) ?? input.fallback;
  const width = Math.min(GUIDE_WIDTH, area.width - 2 * GAP);
  const height = Math.round(
    Math.min(HEIGHT.max, Math.max(HEIGHT.min, input.height), area.height - 2 * GAP),
  );
  const right = area.x + area.width;
  const within = (y: number) =>
    Math.round(Math.min(Math.max(y, area.y + GAP), area.y + area.height - height - GAP));
  if (!settings)
    return {
      box: {
        x: right - width - GAP,
        y: within(area.y + (area.height - height) / 2),
        width,
        height,
      },
      side: 'left',
    };
  const y = within(settings.y + (settings.height - height) / 2);
  const after = Math.round(settings.x + settings.width + GAP);
  if (after + width + GAP <= right) return { box: { x: after, y, width, height }, side: 'left' };
  const before = Math.round(settings.x - GAP - width);
  if (before - GAP >= area.x) return { box: { x: before, y, width, height }, side: 'right' };
  const x = Math.round(Math.max(area.x + GAP, settings.x + SIDEBAR - width));
  return {
    box: { x, y: within(settings.y + settings.height - height - GAP), width, height },
    side: 'right',
  };
}
