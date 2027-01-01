export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 3;
const steps = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 2.5, 3];

/** Next zoom level up or down from any value, clamped to the range. */
export function zoomStep(zoom: number, direction: 1 | -1): number {
  if (direction === 1) return steps.find((step) => step > zoom + 0.001) ?? ZOOM_MAX;
  return [...steps].reverse().find((step) => step < zoom - 0.001) ?? ZOOM_MIN;
}

/** Zoom that fits `content` into `available` (with padding), never above 100% unless asked. */
export function fitZoom(available: number, content: number, padding = 48, max = 1): number {
  if (available <= 0 || content <= 0) return 1;
  return Math.max(ZOOM_MIN, Math.min(max, (available - padding) / content));
}
