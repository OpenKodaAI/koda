import { fontSizeRange } from './preferences-store';

/** The type ramp from the design tokens, in px: [size, line height]. */
const ramp = {
  '2xs': [11, 16],
  xs: [12, 16],
  sm: [13, 20],
  base: [14, 22],
  lg: [16, 24],
  xl: [20, 28],
  '2xl': [24, 32],
  '3xl': [32, 40],
} as const;

/** Rounds to the nearest half pixel so text stays crisp. */
function half(value: number): number {
  return Math.round(value * 2) / 2;
}

/**
 * CSS custom properties that rescale the `--text-*` tokens for an interface font size.
 * Returns an empty object at the baseline so the stylesheet values apply untouched.
 */
export function fontScaleVars(fontSize: number): Record<string, string> {
  const size = Math.min(fontSizeRange.max, Math.max(fontSizeRange.min, fontSize));
  if (size === fontSizeRange.base) return {};
  const scale = size / fontSizeRange.base;
  const vars: Record<string, string> = {};
  for (const [name, [font, line]] of Object.entries(ramp)) {
    vars[`--text-${name}`] = `${half(font * scale)}px`;
    vars[`--text-${name}--line-height`] = `${half(line * scale)}px`;
  }
  return vars;
}

/** Names of every variable `fontScaleVars` can set, so they can be cleared. */
export const fontScaleVarNames: readonly string[] = Object.keys(ramp).flatMap((name) => [
  `--text-${name}`,
  `--text-${name}--line-height`,
]);
