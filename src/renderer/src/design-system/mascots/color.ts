import type { MascotHue } from '@/domain';

/** Colours for one plush body. Tuned to read on both the dark and light themes. */
export interface MascotPalette {
  /** Sunlit top of the fur. */
  light: string;
  /** Main fur colour. */
  base: string;
  /** Shadow side of the fur. */
  dark: string;
  /** Deepest fur, used for the back fringe and the contact shadow. */
  deep: string;
  /** Bright strand tips. */
  sheen: string;
  /** Felt eyes. */
  eye: string;
  /** Accent marks drawn around the mascot (sparks, dots). */
  ring: string;
  /** Translucent tint for backgrounds behind a mascot. */
  soft: string;
}

interface HueDef {
  /** OKLCH hue in degrees. */
  h: number;
  /** Chroma multiplier: neutrals sit near 0. */
  chroma: number;
  /** Lightness offset; pale furs go up, earthy furs go down. */
  lift: number;
}

const hueDefs: Record<MascotHue, HueDef> = {
  coral: { h: 22, chroma: 1, lift: 0 },
  tangerine: { h: 52, chroma: 1.05, lift: 0.03 },
  honey: { h: 82, chroma: 0.95, lift: 0.08 },
  moss: { h: 138, chroma: 0.85, lift: 0.02 },
  mint: { h: 166, chroma: 0.7, lift: 0.07 },
  lagoon: { h: 208, chroma: 0.9, lift: 0.02 },
  sky: { h: 248, chroma: 1, lift: 0 },
  iris: { h: 286, chroma: 1, lift: 0 },
  orchid: { h: 332, chroma: 0.9, lift: 0.02 },
  cocoa: { h: 48, chroma: 0.42, lift: -0.1 },
  fog: { h: 255, chroma: 0.1, lift: 0.02 },
};

/** Every fur colour, in picker order. */
export const mascotHues = Object.keys(hueDefs) as MascotHue[];

const clampHue = (hue: number) => (((Math.round(hue * 10) / 10) % 360) + 360) % 360;
const fmt = (n: number) => Number(n.toFixed(3));

/** `oklch(l c h)` for a hue in degrees; defaults suit chips, dots and chart marks on both themes. */
export function hueColor(
  hue: number,
  { l = 0.72, c = 0.14, alpha }: { l?: number; c?: number; alpha?: number } = {},
): string {
  const base = `oklch(${fmt(l)} ${fmt(c)} ${clampHue(hue)}`;
  return alpha === undefined ? `${base})` : `${base} / ${fmt(alpha)})`;
}

/** Translucent tint of a hue for tag backgrounds and selected states. */
export function hueSoft(hue: number): string {
  return hueColor(hue, { l: 0.7, c: 0.14, alpha: 0.16 });
}

/** Whether a string is one of the named fur colours. */
export function isMascotHue(value: unknown): value is MascotHue {
  return typeof value === 'string' && value in hueDefs;
}

/** The hue angle of a fur colour, for code that blends it with other OKLCH colours. */
export function mascotHueDegrees(hue: MascotHue): number {
  return (hueDefs[hue] ?? hueDefs.sky).h;
}

/**
 * A fur colour as a flat accent (text, chart marks, dots). `c` is scaled by the fur's chroma, so
 * neutral furs stay neutral.
 */
export function mascotHueColor(
  hue: MascotHue,
  { l = 0.72, c = 0.14, alpha }: { l?: number; c?: number; alpha?: number } = {},
): string {
  const def = hueDefs[hue] ?? hueDefs.sky;
  return hueColor(def.h, { l, c: c * Math.max(def.chroma, 0.35), alpha });
}

/** Every colour a plush body needs, from its fur name. */
export function mascotPalette(hue: MascotHue): MascotPalette {
  const { h, chroma: k, lift } = hueDefs[hue] ?? hueDefs.sky;
  // Darker fur drifts a little warmer, like real dyed fabric in shadow.
  const shadowHue = h + (h > 60 && h < 120 ? -12 : 4);
  return {
    light: hueColor(h, { l: 0.86 + lift / 2, c: 0.11 * k }),
    base: hueColor(h, { l: 0.72 + lift, c: 0.15 * k }),
    dark: hueColor(shadowHue, { l: 0.56 + lift, c: 0.14 * k }),
    deep: hueColor(shadowHue, { l: 0.4 + lift, c: 0.1 * k }),
    sheen: hueColor(h, { l: 0.95, c: 0.04 * k }),
    eye: hueColor(h, { l: 0.97, c: 0.012 }),
    ring: hueColor(h, { l: 0.74 + lift / 2, c: 0.15 * Math.max(k, 0.4) }),
    soft: hueColor(h, { l: 0.72, c: 0.13 * Math.max(k, 0.4), alpha: 0.16 }),
  };
}
