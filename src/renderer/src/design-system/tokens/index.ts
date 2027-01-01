/** TypeScript mirror of the tokens that JS needs (motion timings, hue palette). */

export const duration = { instant: 0.08, fast: 0.12, base: 0.18, slow: 0.24 } as const;

export const ease = {
  out: [0.23, 1, 0.32, 1],
  inOut: [0.65, 0, 0.35, 1],
  spring: [0.34, 1.56, 0.64, 1],
} as const;

export const spring = {
  snappy: { type: 'spring', stiffness: 520, damping: 38, mass: 0.8 },
  soft: { type: 'spring', stiffness: 260, damping: 26 },
} as const;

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
