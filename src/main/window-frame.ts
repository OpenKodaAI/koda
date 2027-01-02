import { release } from 'node:os';
import { nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron';
import * as z from 'zod';
import { FRAME_MATERIAL_ARGUMENT } from '@koda/contracts/desktop-ipc';
import { ThemeSchema } from '@koda/contracts/entities/settings';

/** `--bg-frame` of the two themes (a test compares them): what a resize shows before the page. */
export const FRAME = { dark: '#0f0f14', light: '#ebebf0' } as const;
/** The buttons of the window on Windows and Linux, which the system draws on the frame. */
const BUTTONS = { dark: '#b4b4b8', light: '#5b5b61' } as const;
const CLEAR = '#00000000';
const TITLE_BAR = 44;

export interface System {
  platform: NodeJS.Platform;
  release: string;
}
export const thisSystem = (): System => ({ platform: process.platform, release: release() });

const themeNow = () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
/** The colour of a window that Koda fills itself, in the theme that the system or Koda has now. */
export const frameColor = (): string => FRAME[themeNow()];

/**
 * A material that the system draws behind the window (ADR 0211). On an older Windows, Electron would
 * leave the window see-through with nothing behind the page, so it is asked for by the build number
 * of the system that has it: Windows 11 22H2.
 */
function materialOf({ platform, release: version }: System) {
  if (platform === 'darwin') return 'vibrancy';
  const build = Number(version.split('.')[2]);
  return platform === 'win32' && build >= 22_621 ? 'acrylic' : undefined;
}

const overlay = () => ({
  color: CLEAR,
  symbolColor: BUTTONS[themeNow()],
  height: TITLE_BAR,
});

/**
 * The options of a window for its frame. `transparent` stays off: with it the system takes away the
 * shadow and the round corners, and the window cannot be maximised on Windows.
 */
export function frameOptions(system: System = thisSystem()) {
  const material = materialOf(system);
  const isMac = system.platform === 'darwin';
  return {
    backgroundColor: material ? CLEAR : frameColor(),
    // The state of the window as in every app of the Mac: still and quiet while another app is used.
    ...(material === 'vibrancy' ? { vibrancy: 'sidebar', visualEffectState: 'followWindow' } : {}),
    ...(material === 'acrylic' ? { backgroundMaterial: 'acrylic' } : {}),
    // The renderer draws its own title bar; the OS only contributes window controls.
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    titleBarOverlay: isMac ? false : overlay(),
    webPreferences: { additionalArguments: material ? [FRAME_MATERIAL_ARGUMENT] : [] },
  } as const satisfies BrowserWindowConstructorOptions;
}

const LookSchema = z.object({ theme: ThemeSchema, translucent: z.boolean() });
type Look = z.infer<typeof LookSchema>;
const windows = new WeakMap<BrowserWindow, (look: Look) => void>();

/** Keeps the colour, the material and the buttons of a window as Koda looks, until it is closed. */
export function keepFrame(window: BrowserWindow, system: System = thisSystem()): void {
  const material = materialOf(system);
  let on = material !== undefined;
  const paint = () => {
    if (window.isDestroyed()) return;
    window.setBackgroundColor(on ? CLEAR : frameColor());
    if (system.platform !== 'darwin') window.setTitleBarOverlay(overlay());
  };
  nativeTheme.on('updated', paint);
  window.once('closed', () => nativeTheme.off('updated', paint));
  windows.set(window, ({ theme, translucent }) => {
    const changed = material !== undefined && on !== translucent;
    if (changed) on = translucent;
    if (changed && material === 'vibrancy') window.setVibrancy(on ? 'sidebar' : null);
    // Without its material Windows leaves a white window behind, so it is painted after.
    if (changed && material === 'acrylic') window.setBackgroundMaterial(on ? 'acrylic' : 'none');
    if (nativeTheme.themeSource === theme) paint();
    else nativeTheme.themeSource = theme;
  });
}

/** What the page of a window says about its look, at its first frame and after each change. */
export function applyLook(window: BrowserWindow, input: unknown): void {
  const look = LookSchema.safeParse(input);
  if (look.success) windows.get(window)?.(look.data);
}
