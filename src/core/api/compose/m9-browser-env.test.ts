import { describe, expect, it } from 'vitest';
import { browserEnv } from './m9-browser-env';

const FILE = '/run/user/1000/gdm/Xauthority';
const base = {
  source: { PATH: '/bin', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', API_TOKEN: 'canary' },
  platform: 'linux',
  enginesDir: '/data/ms-playwright',
  headless: false,
  xAuthority: FILE,
} as const;
const always = { PATH: '/bin', PLAYWRIGHT_BROWSERS_PATH: '/data/ms-playwright' };
const display = { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' };

describe('R4499: the environment of the browser', () => {
  it('a window on Linux gets the display and the X authority file, and nothing else is added', () => {
    expect(browserEnv(base)).toEqual({ ...always, ...display, XAUTHORITY: FILE });
  });

  it('a browser without a window gets no name of a display', () => {
    expect(browserEnv({ ...base, headless: true })).toEqual(always);
  });

  it.each([undefined, '', 'Xauthority', '../Xauthority', '~/.Xauthority'])(
    'passes no path that is not absolute (%s)',
    (xAuthority) => {
      expect(browserEnv({ ...base, xAuthority })).toEqual({ ...always, ...display });
    },
  );

  it.each(['darwin', 'win32'] as const)('passes no such file on %s', (platform) => {
    expect(browserEnv({ ...base, platform })).toEqual(always);
  });
});
