export { conceptIcons, type Concept } from './concepts';

/** Stroke for every lucide icon. Small confirmation marks (checks, sort arrows) may use 2–2.5. */
export const ICON_STROKE = 1.75;

/**
 * Icon sizes in px. `dense` 14 (`size-3.5`): meta rows, chips, menus in tight lists.
 * `default` 16 (`size-4`): controls, rows, menu items. `rail` 20 (`size-5`): the sidebar rail and
 * large empty states. `tile` 24/32: catalog tiles and brand logos in cards.
 */
export const iconSizes = { dense: 14, default: 16, rail: 20, tile: 24, hero: 32 } as const;
export * from './permissions';
