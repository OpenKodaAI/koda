import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acrylic, hex, mac, over, type Rgb, type Theme } from '../../test/fixtures/frame-material';

const css = readFileSync(
  join(import.meta.dirname, '../renderer/src/design-system/tokens/index.css'),
  'utf8',
);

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
/** `rgb(255 255 255 / 0.07)`: a state layer. */
const layer = (value: string) => {
  const [r = 0, g = 0, b = 0, alpha = 0] = (value.match(/[\d.]+/g) ?? []).map(Number);
  return { color: [r, g, b] as Rgb, alpha };
};
const linear = (value: number) =>
  value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4;
const luminance = ([r, g, b]: Rgb) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const contrast = (a: Rgb, b: Rgb) => {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

/** What may be behind the window: the extremes, between which every wallpaper lies, and loud colours. */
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
  const ground = (material: Rgb, states = '') =>
    (states.match(/\S+/g) ?? []).reduce(
      (below, state) => {
        const { color, alpha } = layer(token(theme, state));
        return over(color, alpha, below);
      },
      over(frame, tint, material),
    );
  const lowest = (word: string, states: (string | undefined)[]) =>
    Math.min(
      ...BEHIND.flatMap((behind) => [mac(theme, behind), acrylic(theme, behind)]).flatMap(
        (material) =>
          states.map((state) => contrast(hex(token(theme, word)), ground(material, state))),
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

  /** The largest step of one colour channel between two things behind the window, of 255. */
  const step = (one: Rgb, other: Rgb) =>
    Math.max(...ground(one).map((part, at) => Math.abs(part - (ground(other)[at] ?? 0))));

  it('shows that something is behind it', () => {
    expect(step(mac(theme, hex('#ffffff')), mac(theme, hex('#000000')))).toBeGreaterThan(30);
    // Acrylic evens out the brightness and keeps the hue.
    expect(step(acrylic(theme, hex('#ff0000')), acrylic(theme, hex('#0000ff')))).toBeGreaterThan(8);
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
