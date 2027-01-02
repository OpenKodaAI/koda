import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FRAME_MATERIAL_ARGUMENT } from '@koda/contracts/desktop-ipc';

const theme = vi.hoisted(() => ({ dark: true, source: 'system', sources: [] as string[] }));
const nativeTheme = vi.hoisted(() => ({ current: undefined as unknown as EventEmitter }));
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  const fake = Object.defineProperties(new Emitter(), {
    shouldUseDarkColors: { get: () => theme.dark },
    themeSource: {
      get: () => theme.source,
      set: (source: string) => {
        theme.source = source;
        theme.sources.push(source);
        if (source !== 'system') theme.dark = source === 'dark';
        fake.emit('updated');
      },
    },
  });
  nativeTheme.current = fake;
  return { nativeTheme: fake };
});
const { applyLook, FRAME, frameOptions, keepFrame } = await import('./window-frame');

const MAC = { platform: 'darwin', release: '25.2.0' } as const;
const WIN11 = { platform: 'win32', release: '10.0.22631' } as const;
const WIN11_FIRST = { platform: 'win32', release: '10.0.22000' } as const;
const WIN10 = { platform: 'win32', release: '10.0.19045' } as const;
const LINUX = { platform: 'linux', release: '6.18.44' } as const;

function fakeWindow() {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push([name, ...args]);
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setVibrancy: record('vibrancy'),
    setBackgroundMaterial: record('material'),
    setBackgroundColor: record('color'),
    setTitleBarOverlay: record('overlay'),
  });
  return { window: window as unknown as BrowserWindow, calls };
}

beforeEach(() => {
  theme.dark = true;
  theme.source = 'system';
  theme.sources = [];
  nativeTheme.current.removeAllListeners();
});

describe('R5871: what a window is made of', () => {
  it('lets the system blur what is behind the window on macOS', () => {
    const options = frameOptions(MAC);
    expect(options).toMatchObject({
      vibrancy: 'sidebar',
      visualEffectState: 'followWindow',
      backgroundColor: '#00000000',
    });
    // A `transparent` window would lose the shadow and the round corners of the system.
    expect(options).not.toHaveProperty('transparent');
    expect(options).not.toHaveProperty('backgroundMaterial');
  });

  it('uses acrylic from Windows 11 22H2', () => {
    const options = frameOptions(WIN11);
    expect(options).toMatchObject({ backgroundMaterial: 'acrylic', backgroundColor: '#00000000' });
    expect(options).not.toHaveProperty('vibrancy');
  });

  it.each([
    ['the first Windows 11', WIN11_FIRST],
    ['Windows 10', WIN10],
    ['Linux', LINUX],
  ])('is solid on %s, which would show a hole', (_name, system) => {
    const dark = frameOptions(system);
    expect(dark.backgroundColor).toBe(FRAME.dark);
    expect(dark).not.toHaveProperty('backgroundMaterial');
    expect(dark).not.toHaveProperty('vibrancy');
    theme.dark = false;
    expect(frameOptions(system).backgroundColor).toBe(FRAME.light);
  });

  it('tells the page whether there is a material', () => {
    const told = (system: Parameters<typeof frameOptions>[0]) =>
      frameOptions(system).webPreferences.additionalArguments.includes(FRAME_MATERIAL_ARGUMENT);
    expect([MAC, WIN11].map(told)).toEqual([true, true]);
    expect([WIN11_FIRST, WIN10, LINUX].map(told)).toEqual([false, false, false]);
  });

  it('has the colours of the page, so a resize shows no other one', () => {
    const css = readFileSync(
      join(import.meta.dirname, '../renderer/src/design-system/tokens/index.css'),
      'utf8',
    );
    const frames = [...css.matchAll(/--bg-frame: (#[0-9a-f]{6});/g)].map((match) => match[1]);
    expect(frames).toEqual([FRAME.dark, FRAME.light]);
  });
});

describe('R5872: the material follows Koda', () => {
  it('has the theme of Koda and not that of the system', () => {
    const { window } = fakeWindow();
    keepFrame(window, MAC);
    applyLook(window, { theme: 'light', translucent: true });
    expect(theme.source).toBe('light');
    applyLook(window, { theme: 'light', translucent: true });
    expect(theme.sources).toEqual(['light']);
  });

  it('takes the material away and gives it back with the setting', () => {
    const { window, calls } = fakeWindow();
    keepFrame(window, MAC);
    applyLook(window, { theme: 'dark', translucent: false });
    expect(calls).toEqual([
      ['vibrancy', null],
      ['color', FRAME.dark],
    ]);
    calls.length = 0;
    applyLook(window, { theme: 'dark', translucent: true });
    expect(calls).toEqual([
      ['vibrancy', 'sidebar'],
      ['color', '#00000000'],
    ]);
  });

  it('paints the window again after Windows cleared it to white with the material', () => {
    const { window, calls } = fakeWindow();
    keepFrame(window, WIN11);
    applyLook(window, { theme: 'system', translucent: false });
    expect(calls.map(([name, value]) => [name, value])).toEqual([
      ['material', 'none'],
      ['color', FRAME.dark],
      ['overlay', { color: '#00000000', symbolColor: '#b4b4b8', height: 44 }],
    ]);
  });

  it('never asks for a material that the system does not have', () => {
    for (const system of [WIN10, WIN11_FIRST, LINUX]) {
      const { window, calls } = fakeWindow();
      keepFrame(window, system);
      applyLook(window, { theme: 'dark', translucent: true });
      expect(calls.map(([name]) => name)).not.toContain('material');
      expect(calls).toContainEqual(['color', FRAME.dark]);
    }
  });

  it('follows the system while Koda does, with buttons that can be seen', () => {
    const { window, calls } = fakeWindow();
    keepFrame(window, LINUX);
    theme.dark = false;
    nativeTheme.current.emit('updated');
    expect(calls).toEqual([
      ['color', FRAME.light],
      ['overlay', { color: '#00000000', symbolColor: '#5b5b61', height: 44 }],
    ]);
    window.emit('closed');
    expect(nativeTheme.current.listenerCount('updated')).toBe(0);
  });

  it('ignores a look that is none, and a window it does not know', () => {
    const { window, calls } = fakeWindow();
    keepFrame(window, MAC);
    for (const look of [null, {}, { theme: 'pink', translucent: true }, { theme: 'dark' }])
      applyLook(window, look);
    applyLook(fakeWindow().window, { theme: 'dark', translucent: true });
    expect(calls).toEqual([]);
    expect(theme.sources).toEqual([]);
  });
});
