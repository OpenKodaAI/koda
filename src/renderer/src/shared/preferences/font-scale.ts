import { fontSizeRange } from './preferences-store';

/** The type ramp from the design tokens, in px: [size, line height]. */
const ramp = {
  '2xs': [11, 16],
  xs: [12, 16],
  sm: [13, 20],
  base: [14, 22],
  lg: [16, 24],
  xl: [18, 26],
  '2xl': [23, 30],
  '3xl': [36, 42],
} as const;

/** The same steps in the hand (`design-system/tokens/touch.css`). */
const phoneRamp: Record<keyof typeof ramp, readonly [number, number]> = {
  '2xs': [12, 16],
  xs: [13, 18],
  sm: [15, 22],
  base: [16, 24],
  lg: [17, 26],
  xl: [20, 28],
  '2xl': [26, 32],
  '3xl': [32, 38],
};

/** Where the steps of a phone count: the variant `phone` of the tokens. */
export const PHONE_TEXT = '(pointer: coarse) and (max-width: 699px)';

/** Rounds to the nearest half pixel so text stays crisp. */
function half(value: number): number {
  return Math.round(value * 2) / 2;
}

/**
 * CSS custom properties that rescale the `--text-*` tokens for an interface font size.
 * Returns an empty object at the baseline so the stylesheet values apply untouched.
 */
export function fontScaleVars(fontSize: number, phone = false): Record<string, string> {
  const size = Math.min(fontSizeRange.max, Math.max(fontSizeRange.min, fontSize));
  if (size === fontSizeRange.base) return {};
  const scale = size / fontSizeRange.base;
  const vars: Record<string, string> = {};
  for (const [name, [font, line]] of Object.entries(phone ? phoneRamp : ramp)) {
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
