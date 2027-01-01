import type { Box } from './own-windows';

export const SIGN = { width: 360, height: 40 } as const;
export const PANEL_WIDTH = 380;
const PANEL_HEIGHT = { min: 120, max: 520 } as const;
const GAP = 16;

/** Top centre of the screen the agent controls (L23 §5.7). */
export function signBox(display: Box): Box {
  const x = Math.round(display.x + (display.width - SIGN.width) / 2);
  return { ...SIGN, x, y: display.y };
}

/** The corner that is farthest from the pointer, where the agent worked last. */
export function panelBox(area: Box, pointer: { x: number; y: number }, wanted: number): Box {
  const height = Math.round(
    Math.min(PANEL_HEIGHT.max, Math.max(PANEL_HEIGHT.min, wanted), area.height - 2 * GAP),
  );
  const width = Math.min(PANEL_WIDTH, area.width - 2 * GAP);
  const xs = [area.x + area.width - width - GAP, area.x + GAP];
  // The sign is at the top.
  const ys = [area.y + area.height - height - GAP, area.y + SIGN.height + GAP];
  const corners = ys.flatMap((y) => xs.map((x) => ({ x, y, width, height })));
  const distance = (box: Box) =>
    Math.hypot(box.x + box.width / 2 - pointer.x, box.y + box.height / 2 - pointer.y);
  return corners.reduce((best, box) => (distance(box) > distance(best) ? box : best));
}
