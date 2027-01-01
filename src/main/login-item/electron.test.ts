import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { loginItem } from './electron';

const config = mkdtempSync(join(tmpdir(), 'koda-login-electron-'));
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => config,
    setLoginItemSettings: () => undefined,
    getLoginItemSettings: () => ({ openAtLogin: false }),
  },
}));
vi.mock('../crash/electron', () => ({ manifestOf: () => ({ signingTrack: 'signed' }) }));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(config, { recursive: true, force: true });
});

it.skipIf(process.platform !== 'linux')(
  'L26 AC 7: Koda from the deb, started by another AppImage, starts itself at login',
  () => {
    // The terminal of an editor that is an AppImage leaves these two behind.
    vi.stubEnv('APPIMAGE', '/home/you/Applications/Editor.AppImage');
    vi.stubEnv('APPDIR', '/tmp/.mount_EditorX');
    loginItem().set(true);
    const entry = readFileSync(join(config, 'autostart', 'dev.koda.app.desktop'), 'utf8');
    expect(entry).toContain(`Exec="${process.execPath}" --hidden`);
  },
);
