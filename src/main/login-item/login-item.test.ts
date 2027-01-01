import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { plainFiles } from './files';
import { createLoginItem, type LoginItemSystem } from './index';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'koda-login-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const LINUX = { platform: 'linux', track: 'unsigned' } as const;
const MAC = { platform: 'darwin', track: 'unsigned' } as const;

function item(given: Partial<LoginItemSystem>) {
  let on = false;
  const service = { set: vi.fn((now: boolean) => void (on = now)), on: vi.fn(() => on) };
  const entry = createLoginItem({
    ...LINUX,
    executable: '/opt/Koda/koda',
    ...{ home, config: join(home, '.config'), files: plainFiles, service },
    ...given,
  });
  return { entry, service };
}
const autostart = () => join(home, '.config/autostart/dev.koda.app.desktop');
const agent = () => join(home, 'Library/LaunchAgents/dev.koda.app.plist');

describe('L26 AC 7: the login item of each system', () => {
  it('L26 AC 7: Linux has an autostart entry, which setting false removes', () => {
    const { entry, service } = item({});
    expect(entry.on()).toBe(false);
    expect(entry.set(true)).toEqual({ ok: true, method: 'autostart' });
    expect(readFileSync(autostart(), 'utf8')).toContain('\nExec="/opt/Koda/koda" --hidden\n');
    expect(entry.on()).toBe(true);
    expect(entry.set(false)).toEqual({ ok: true, method: 'autostart' });
    expect(existsSync(autostart())).toBe(false);
    expect(entry.set(false).ok).toBe(true);
    expect(service.set).not.toHaveBeenCalled();
  });

  it('L26 AC 7: a Mac with an unsigned build has a LaunchAgent, which setting false removes', () => {
    const { entry, service } = item({
      ...MAC,
      executable: '/Applications/R&D/Koda.app/Contents/MacOS/Koda',
    });
    expect(entry.set(true)).toEqual({ ok: true, method: 'launch-agent' });
    const text = readFileSync(agent(), 'utf8');
    expect(text).toContain('<string>/Applications/R&amp;D/Koda.app/Contents/MacOS/Koda</string>');
    expect(text).toContain('<string>--hidden</string>');
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(entry.on()).toBe(true);
    expect(entry.remove()).toEqual({ ok: true, method: 'launch-agent' });
    expect(existsSync(agent())).toBe(false);
    expect(service.set).not.toHaveBeenCalled();
  });

  it.each([
    ['darwin', 'signed'],
    ['win32', 'unsigned'],
    ['win32', 'signed'],
  ] as const)('L26 AC 7: %s with a %s build asks the system', (platform, track) => {
    const { entry, service } = item({ platform, track });
    expect(entry.set(true)).toEqual({ ok: true, method: 'login-item' });
    expect(service.set).toHaveBeenLastCalledWith(true);
    expect(entry.on()).toBe(true);
    expect(entry.remove()).toEqual({ ok: true, method: 'login-item' });
    expect(service.set).toHaveBeenLastCalledWith(false);
    expect(existsSync(join(home, 'Library'))).toBe(false);
  });
});

describe('the login item (L26 §5.7)', () => {
  it('says that it did not change when the system keeps it off or the folder takes no file', () => {
    const forbidden = { set: () => undefined, on: () => false };
    expect(item({ platform: 'win32', service: forbidden }).entry.set(true)).toEqual({
      ...{ ok: false, method: 'login-item' },
    });
    writeFileSync(join(home, '.config'), 'a file where the folder should be');
    expect(item({}).entry.set(true)).toEqual({ ok: false, method: 'autostart' });
  });

  it('writes a path with every character that the file gives a meaning', () => {
    const { entry } = item({ executable: '/home/a b/100%/$x`"\\/Koda.AppImage' });
    entry.set(true);
    expect(readFileSync(autostart(), 'utf8')).toContain(
      String.raw`Exec="/home/a b/100%%/\\$x\\` + '`' + String.raw`\\"\\\\/Koda.AppImage" --hidden`,
    );
  });

  it.each(['Hidden=true', 'X-GNOME-Autostart-enabled=false'])(
    'is off when a desktop wrote %s, and stays so at the next start',
    (line) => {
      const { entry } = item({});
      const text = `[Desktop Entry]\nType=Application\nExec=/old/koda --hidden\n${line}\n`;
      entry.set(true);
      writeFileSync(autostart(), text);
      expect(entry.on()).toBe(false);
      entry.settle();
      expect(readFileSync(autostart(), 'utf8')).toBe(text);
    },
  );

  it('follows an AppImage to its new place, and keeps what a person added', () => {
    item({ executable: '/old/Koda.AppImage' }).entry.set(true);
    writeFileSync(autostart(), `${readFileSync(autostart(), 'utf8')}X-GNOME-Autostart-Delay=20\n`);
    const { entry } = item({ executable: '/new/Koda.AppImage' });
    entry.settle();
    const text = readFileSync(autostart(), 'utf8');
    expect(text).toContain('Exec="/new/Koda.AppImage" --hidden');
    expect(text).not.toContain('/old/');
    expect(text).toContain('X-GNOME-Autostart-Delay=20');
  });

  it('makes no entry at a start when there was none', () => {
    for (const given of [LINUX, MAC, { ...MAC, track: 'signed' as const }]) {
      const { entry, service } = item(given);
      entry.settle();
      expect(service.set).not.toHaveBeenCalled();
    }
    expect([existsSync(autostart()), existsSync(agent())]).toEqual([false, false]);
  });

  it('moves a Mac from the LaunchAgent to the app service with the first signed build', () => {
    item(MAC).entry.set(true);
    const { entry, service } = item({ ...MAC, track: 'signed' });
    entry.settle();
    expect(service.set).toHaveBeenCalledExactlyOnceWith(true);
    expect(existsSync(agent())).toBe(false);
    expect(entry.on()).toBe(true);
  });

  it('keeps the LaunchAgent when macOS refuses the app service, and removes both when asked', () => {
    item(MAC).entry.set(true);
    const refused = { set: vi.fn(), on: () => false };
    const { entry } = item({ ...MAC, track: 'signed', service: refused });
    entry.settle();
    expect(existsSync(agent())).toBe(true);
    expect(entry.remove()).toEqual({ ok: true, method: 'login-item' });
    expect(refused.set).toHaveBeenLastCalledWith(false);
    expect(existsSync(agent())).toBe(false);
  });

  it('registers nothing for a build of a developer', () => {
    const { entry, service } = item({ track: undefined });
    expect(entry.set(true)).toEqual({ ok: false, method: 'unsupported' });
    expect(entry.on()).toBeNull();
    expect(entry.remove()).toEqual({ ok: true, method: 'none' });
    entry.settle();
    expect(service.set).not.toHaveBeenCalled();
    expect(existsSync(join(home, '.config'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'cannot tell when the entry is not readable',
    () => {
      const { entry } = item({});
      entry.set(true);
      chmodSync(autostart(), 0);
      expect(entry.on()).toBeNull();
    },
  );
});
