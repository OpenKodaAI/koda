import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { GUIDE_FILE, guideAddon } from './addon';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'koda-guide-'));
  mkdirSync(join(root, 'addons'));
  writeFileSync(join(root, GUIDE_FILE), '');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const open = (settings: unknown, screen: unknown = false) =>
  guideAddon([root], 'darwin', () => ({ settings: () => settings, screen: () => screen }));

it('is there only on macOS, with its file', () => {
  expect(guideAddon([root], 'linux', () => ({}))).toBeUndefined();
  expect(guideAddon([join(root, 'none')], 'darwin', () => ({}))).toBeUndefined();
  expect(guideAddon([root], 'darwin', () => ({ settings: 1 }))).toBeUndefined();
  expect(
    guideAddon([root], 'darwin', () => {
      throw new Error('a broken file');
    }),
  ).toBeUndefined();
  expect(open(null)?.file).toBe(join(root, GUIDE_FILE));
});

it('passes on a window that can be one', () => {
  const box = { x: -300, y: 20, width: 715, height: 600 };
  expect(open({ open: true, box })?.settings()).toEqual({ open: true, box });
  expect(open({ open: false, box: null })?.settings()).toEqual({ open: false, box: null });
  for (const wrong of [
    null,
    { open: true },
    { open: true, box: { ...box, width: 0 } },
    { open: true, box: { ...box, x: Number.NaN } },
    { open: true, box, name: 'Accessibility' },
  ])
    expect(open(wrong)?.settings()).toBeUndefined();
});

it('takes only a real yes for the screen', () => {
  expect(open(null, true)?.screen()).toBe(true);
  expect(open(null, 1)?.screen()).toBe(false);
});
