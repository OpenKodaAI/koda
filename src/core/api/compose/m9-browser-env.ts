import { isAbsolute } from 'node:path';
import { buildChildEnv } from '../../secrets';

/**
 * The environment of a browser (L03 §5.5). A window on Linux needs the display and the path of the
 * file that signs in to the X server (R4499). A browser without a window gets no name of a display.
 */
export function browserEnv(input: {
  source: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  enginesDir: string;
  headless: boolean;
  xAuthority: string | undefined;
}): Record<string, string> {
  const { source, platform, headless, xAuthority } = input;
  const window = platform === 'linux' && !headless;
  const env = buildChildEnv({
    consumer: 'browser-driver',
    source,
    platform,
    set: {
      PLAYWRIGHT_BROWSERS_PATH: input.enginesDir,
      ...(window && xAuthority && isAbsolute(xAuthority) ? { XAUTHORITY: xAuthority } : {}),
    },
  });
  if (headless) {
    delete env['DISPLAY'];
    delete env['WAYLAND_DISPLAY'];
  }
  return env;
}
