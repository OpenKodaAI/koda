/** TypeScript mirror of the tokens that JS needs (motion timings, hue palette). */

export const duration = { instant: 0.08, fast: 0.12, base: 0.18, slow: 0.24 } as const;

export const ease = {
  out: [0.23, 1, 0.32, 1],
  inOut: [0.65, 0, 0.35, 1],
  spring: [0.34, 1.56, 0.64, 1],
} as const;

/**
 * The springs of the app, each for one kind of movement. `press` a button under the pointer,
 * `control` something small that changes (selection, switch, menu), `page` one screen that gives way
 * to another, `route` the navigation, `compact` a small thing that appears, `open` and `close` a panel.
 */
export const spring = {
  press: { type: 'spring', stiffness: 1218, damping: 62.8 },
  control: { type: 'spring', stiffness: 504, damping: 39.5 },
  page: { type: 'spring', stiffness: 305, damping: 32.1 },
  route: { type: 'spring', stiffness: 273, damping: 28.4 },
  compact: { type: 'spring', stiffness: 247, damping: 23.2 },
  open: { type: 'spring', stiffness: 224, damping: 23.3 },
  close: { type: 'spring', stiffness: 342, damping: 34 },
} as const;

/** Items of a list arrive 18ms after one another; from the ninth on, together with the eighth. */
export const staggerStep = 0.018;
export const staggerLimit = 8;

/** Hues (OKLCH degrees) available for mascots, tags and chart series. */
export const hues = {
  red: 25,
  orange: 55,
  amber: 85,
  lime: 125,
  green: 155,
  teal: 190,
  blue: 245,
  indigo: 275,
  violet: 300,
  pink: 350,
} as const;

export type HueName = keyof typeof hues;

/** Ordered categorical series colors for charts, readable on both themes. */
export const chartSeries = [
  'oklch(0.74 0.13 245)',
  'oklch(0.76 0.14 155)',
  'oklch(0.8 0.14 85)',
  'oklch(0.72 0.15 300)',
  'oklch(0.72 0.16 25)',
  'oklch(0.78 0.11 190)',
] as const;
