import { statSync } from 'node:fs';
import { join, win32 } from 'node:path';

/** Chrome and Edge at the places where their installers put them (L23 §5.1). */
export type Channel = 'chrome' | 'msedge';

const POSIX: Partial<Record<NodeJS.Platform, Record<Channel, string>>> = {
  linux: { chrome: '/opt/google/chrome/chrome', msedge: '/opt/microsoft/msedge/msedge' },
  darwin: {
    chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    msedge: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  },
};
const WINDOWS: Record<Channel, readonly string[]> = {
  chrome: ['Google', 'Chrome', 'Application', 'chrome.exe'],
  msedge: ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
};

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

export function findChannel(
  channel: Channel,
  input: {
    platform: NodeJS.Platform;
    env: Readonly<Record<string, string | undefined>>;
    isFile?: (path: string) => boolean;
  },
): string | null {
  const present = input.isFile ?? isFile;
  if (input.platform === 'win32') {
    for (const name of ['LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)']) {
      const key = Object.keys(input.env).find((k) => k.toUpperCase() === name);
      const root = key === undefined ? undefined : input.env[key];
      if (!root || !win32.isAbsolute(root)) continue;
      const path = win32.join(root, ...WINDOWS[channel]);
      if (present(path)) return path;
    }
    return null;
  }
  const path = POSIX[input.platform]?.[channel];
  return path !== undefined && present(path) ? path : null;
}

/** Where the executable is in an archive of Chromium, as in the layout of `playwright-core`. */
export function chromiumExecutable(platform: NodeJS.Platform, arch: string): string | null {
  const mac = [
    'Google Chrome for Testing.app',
    'Contents',
    'MacOS',
    'Google Chrome for Testing',
  ] as const;
  switch (platform) {
    case 'linux':
      return join(arch === 'arm64' ? 'chrome-linux-arm64' : 'chrome-linux64', 'chrome');
    case 'darwin':
      return join(arch === 'arm64' ? 'chrome-mac-arm64' : 'chrome-mac-x64', ...mac);
    case 'win32':
      return join('chrome-win64', 'chrome.exe');
    default:
      return null;
  }
}
