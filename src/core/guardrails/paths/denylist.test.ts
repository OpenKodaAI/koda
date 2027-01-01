import { describe, expect, it } from 'vitest';
import { builtInDenylist } from './denylist';
import { resolvePath } from './resolve';

/** The denylist follows redirected configuration roots (adv-m3 guardrails #25). */
describe('built-in denylist (L09 §5.9)', () => {
  it('denies the credential and agent entries under XDG_CONFIG_HOME and XDG_DATA_HOME too', () => {
    const list = builtInDenylist('/home/u', 'linux', '/home/u/.config/Koda', {
      XDG_CONFIG_HOME: '/srv/cfg',
      XDG_DATA_HOME: '/srv/data',
    });
    expect(list).toEqual(
      expect.arrayContaining([
        '/home/u/.config/gh',
        '/srv/cfg/gh',
        '/srv/cfg/git/credentials',
        '/srv/cfg/google-chrome',
        '/srv/data/keyrings',
        '/home/u/snap/firefox',
        '/home/u/.var/app/org.mozilla.firefox',
      ]),
    );
    // A relative or empty redirect is ignored.
    expect(builtInDenylist('/home/u', 'linux', '/d', { XDG_CONFIG_HOME: 'cfg' })).not.toContain(
      'cfg/gh',
    );
  });

  it('denies the Windows entries under a redirected %APPDATA% and %LOCALAPPDATA%', () => {
    const list = builtInDenylist('C:/Users/u', 'win32', 'C:/Users/u/AppData/Roaming/Koda', {
      APPDATA: 'D:\\Roaming',
      LOCALAPPDATA: 'D:\\Local',
    });
    expect(list).toEqual(
      expect.arrayContaining([
        'D:/Roaming/Microsoft/Credentials',
        'D:/Local/Microsoft/Vault',
        'D:/Local/Google/Chrome/User Data',
      ]),
    );
  });

  it('refuses CONIN$, CONOUT$ and superscript ports as Win32 device names', () => {
    for (const name of ['CONIN$', 'conout$', 'COM¹', 'lpt³.txt']) {
      expect(() =>
        resolvePath(`C:\\x\\${name}`, { cwd: 'C:/x', flavour: 'win32', realpath: (p) => p }),
      ).toThrow(expect.objectContaining({ code: 'guardrail.invalid_path' }));
    }
  });
});
