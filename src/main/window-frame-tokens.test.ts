import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(
  join(import.meta.dirname, '../renderer/src/design-system/tokens/index.css'),
  'utf8',
);

type Rgb = [number, number, number];
type Theme = 'dark' | 'light';

const block = (theme: Theme) => {
  const start = css.indexOf(
    theme === 'dark' ? ":root,\n[data-theme='dark'] {" : "[data-theme='light'] {",
  );
  return css.slice(start, css.indexOf('\n}', start));
};
const token = (theme: Theme, name: string): string => {
  const value = new RegExp(`--${name}: ([^;]+);`).exec(block(theme))?.[1];
  if (!value) throw new Error(`no --${name} in ${theme}`);
  return value;
};
const hex = (value: string): Rgb => {
  const part = (at: number) => parseInt(value.slice(at, at + 2), 16);
  return [part(1), part(3), part(5)];
};
/** `rgb(255 255 255 / 0.07)`: a state layer. */
const layer = (value: string) => {
  const [r = 0, g = 0, b = 0, alpha = 0] = (value.match(/[\d.]+/g) ?? []).map(Number);
  return { color: [r, g, b] as Rgb, alpha };
};
const over = (top: Rgb, alpha: number, below: Rgb): Rgb => {
  const mix = (at: 0 | 1 | 2) => top[at] * alpha + below[at] * (1 - alpha);
  return [mix(0), mix(1), mix(2)];
};
const linear = (value: number) =>
  value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4;
const luminance = ([r, g, b]: Rgb) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const contrast = (a: Rgb, b: Rgb) => {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

/**
 * What may be behind the window, with nothing of the blur and the dimming that the system adds: the
 * extremes, between which every wallpaper lies, and the loudest colours.
 */
const BEHIND: Rgb[] = [
  '#ffffff',
  '#000000',
  '#ff0000',
  '#00ff00',
  '#0000ff',
  '#ffff00',
  '#808080',
].map(hex);

describe.each(['dark', 'light'] as const)('R5873: words on the translucent frame (%s)', (theme) => {
  const tint = parseFloat(token(theme, 'frame-tint')) / 100;
  const frame = hex(token(theme, 'bg-frame'));
  /** The frame with these layers over it, named as `control control` when two lie on each other. */
  const ground = (behind: Rgb, states = '') =>
    (states.match(/\S+/g) ?? []).reduce(
      (below, state) => {
        const { color, alpha } = layer(token(theme, state));
        return over(color, alpha, below);
      },
      over(frame, tint, behind),
    );
  const lowest = (word: string, states: (string | undefined)[]) =>
    Math.min(
      ...BEHIND.flatMap((behind) =>
        states.map((state) => contrast(hex(token(theme, word)), ground(behind, state))),
      ),
    );

  it.each(['fg', 'on-frame-secondary', 'on-frame-muted'])(
    'reads --%s over any wallpaper',
    (word) => {
      const states = [undefined, 'bg-hover', 'control', 'bg-selected'];
      expect(lowest(word, states)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['success', 'warning', 'danger', 'info', 'ai'])(
    'reads the words in --on-frame-%s',
    (word) => {
      expect(lowest(`on-frame-${word}`, [undefined, 'bg-hover'])).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('reads the keys in the search field', () => {
    expect(lowest('on-frame-secondary', ['control control'])).toBeGreaterThanOrEqual(4.5);
  });

  it('sees the marks in --on-frame-faint', () => {
    expect(lowest('on-frame-faint', [undefined, 'bg-hover'])).toBeGreaterThanOrEqual(3);
  });

  it('still lets what is behind through', () => {
    expect(tint).toBeLessThan(0.9);
  });
});

describe('R5874: a frame without decoration', () => {
  it('has no light of its own any more', () => {
    expect(css).not.toMatch(/--glow|@utility ambient|radial-gradient/);
  });

  it('is solid for people who ask the system for less transparency or more contrast', () => {
    const variant = /@custom-variant translucent \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(variant).toContain('(prefers-reduced-transparency: no-preference)');
    expect(variant).toContain('(prefers-contrast: no-preference)');
    expect(variant).toContain('(forced-colors: none)');
  });
});
