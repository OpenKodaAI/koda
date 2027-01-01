/**
 * Named mascot sizes in pixels. Tuned so the eyes read in lists: `sm` sidebar agent rows, `md`
 * conversation rows and chat messages, `lg` small cards, `xl` cards and headers, `hero` editors.
 */
export const mascotSizes = {
  xs: 18,
  sm: 24,
  md: 34,
  lg: 48,
  xl: 72,
  '2xl': 112,
  hero: 184,
} as const;

export type MascotSize = keyof typeof mascotSizes | number;

export function mascotPixels(size: MascotSize): number {
  return typeof size === 'number' ? size : mascotSizes[size];
}

/** At or below this, the fur is drawn as a smooth body: strands would only add noise. */
export const SMOOTH_MAX = 24;
/** From this size up, the fine fur grain and mood ornaments (confetti pops, z's, badge) appear. */
export const RICH_MIN = 56;
/** From this size up, the fur doubles its strands and thins them. */
export const DENSE_MIN = 80;

/** Eyes grow a little on small mascots so the face stays legible. */
export function eyeBoost(px: number): number {
  if (px <= 20) return 1.5;
  if (px <= 32) return 1.25;
  if (px <= 48) return 1.1;
  return 1;
}
