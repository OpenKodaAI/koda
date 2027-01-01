import { hashSeed } from '@/design-system/mascots';
import { hues } from '@/design-system/tokens';

/** Fixed hues for labels used across the fixtures, so a label looks the same everywhere. */
const known: Record<string, number> = {
  bug: hues.red,
  pricing: hues.amber,
  launch: hues.violet,
  ci: hues.indigo,
  safari: hues.blue,
  checkout: hues.green,
  copy: hues.pink,
  spike: hues.orange,
  tax: hues.teal,
  'eu-promo': hues.teal,
};

const palette = Object.values(hues);

/** Stable OKLCH hue for a label name. */
export function labelHue(name: string): number {
  return known[name] ?? palette[hashSeed(name) % palette.length]!;
}
