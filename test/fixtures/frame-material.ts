/**
 * What a system draws between the desktop and the translucent frame, as arithmetic (ADR 0211). A test
 * cannot see the real thing, so the ADR says where each number is from and what is only assumed.
 */
export type Rgb = [number, number, number];
export type Theme = 'dark' | 'light';

export const hex = (value: string): Rgb => {
  const part = (at: number) => parseInt(value.slice(at, at + 2), 16);
  return [part(1), part(3), part(5)];
};
export const over = (top: Rgb, alpha: number, below: Rgb): Rgb => {
  const mix = (at: 0 | 1 | 2) => top[at] * alpha + below[at] * (1 - alpha);
  return [mix(0), mix(1), mix(2)];
};

/** Assumed: Apple publishes no values. The weakest cover of the dark and of the light materials. */
const MAC = {
  dark: { color: '#1f1f1f', cover: 0.45 },
  light: { color: '#f7f7f7', cover: 0.7 },
} as const;
export const mac = (theme: Theme, behind: Rgb): Rgb =>
  over(hex(MAC[theme].color), MAC[theme].cover, behind);

/** Published in WinUI as `AcrylicBackgroundFillColorDefaultBrush`, without its small tint. */
const ACRYLIC = {
  dark: { color: '#2c2c2c', cover: 0.96 },
  light: { color: '#fcfcfc', cover: 0.85 },
} as const;
const brightness = ([r, g, b]: Rgb) => 0.3 * r + 0.59 * g + 0.11 * b;
/** The blend mode `luminosity`: the hue of what is behind stays, and only its brightness changes. */
const withBrightness = (color: Rgb, wanted: number): Rgb => {
  const shift = wanted - brightness(color);
  const moved = color.map((part) => part + shift);
  const [low, high] = [Math.min(...moved), Math.max(...moved)];
  const scale = Math.min(
    1,
    low < 0 ? wanted / (wanted - low) : 1,
    high > 255 ? (255 - wanted) / (high - wanted) : 1,
  );
  const [r = 0, g = 0, b = 0] = moved.map((part) => wanted + (part - wanted) * scale);
  return [r, g, b];
};
export const acrylic = (theme: Theme, behind: Rgb): Rgb => {
  const { color, cover } = ACRYLIC[theme];
  return over(withBrightness(behind, brightness(hex(color))), cover, behind);
};
