import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, type Plugin, type UserConfig } from 'vite';
import { GROUND, ICON, MASKABLE, picture } from './icon';

/**
 * What the phone's app has besides the renderer (L24 §5.8, §5.12; L30 §5.12): the web manifest, an
 * icon, the page around documents of agents and the service worker, which keeps exactly the files of this build.
 *
 * Every address is relative. Over a relay the app lives under `https://relay/r/<room>/`.
 */

const TOUCH = { src: 'apple-touch-icon.png', size: 180, drawing: ICON };
/**
 * The icons of the manifest: PNG only, and one purpose each. Safari passes over an icon that is also
 * maskable, and takes none at all from a list with an SVG in it (L24 §5.12, R5875).
 */
const LISTED = (['any', 'maskable'] as const).flatMap((purpose) =>
  [192, 512].map((size) => ({
    ...{ purpose, size, drawing: purpose === 'any' ? ICON : MASKABLE },
    src: purpose === 'any' ? `icon-${size}.png` : `icon-maskable-${size}.png`,
  })),
);
const PICTURES = [TOUCH, ...LISTED];

/** Without an `id` a browser takes `start_url`, so each room of a relay is an app of its own. */
const MANIFEST = {
  name: 'Koda',
  short_name: 'Koda',
  start_url: './',
  scope: './',
  display: 'standalone',
  // Around the icon while Android starts the app, so the ground of the icon has no edge there.
  background_color: GROUND,
  theme_color: '#000000',
  icons: LISTED.map(({ src, size, purpose }) => ({
    src: `./${src}`,
    sizes: `${size}x${size}`,
    type: 'image/png',
    purpose,
  })),
};

/** What the server sends without a file name of its own (`packages/relay/src/shell.ts`). */
export const SHELL_NAME = /^(?:[\w@-][\w.@-]*\/)*[\w@-][\w.@-]*$/;

/** One id for the app and for the Core of a release: `KODA_BUILD_ID`, as for the desktop. */
export const buildIdOf = (env: NodeJS.ProcessEnv): string => env['KODA_BUILD_ID'] ?? 'dev';

export function pwaDefine(buildId: string): Record<string, string> {
  return { __KODA_BUILD_ID__: JSON.stringify(buildId) };
}

async function worker({ root, buildId, alias }: PwaOptions, files: string[]): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    root,
    define: {
      ...pwaDefine(buildId),
      __KODA_SHELL_FILES__: JSON.stringify(files),
    },
    ...(alias ? { resolve: { alias } } : {}),
    build: {
      write: false,
      copyPublicDir: false,
      rollupOptions: {
        input: join(root, 'src/service-worker.ts'),
        output: { format: 'iife', entryFileNames: 'sw.js' },
      },
    },
  });
  const [bundle] = [result].flat();
  const parts = bundle && 'output' in bundle ? bundle.output : [];
  const [chunk] = parts;
  if (parts.length !== 1 || chunk?.type !== 'chunk')
    throw new Error('The service worker is not one file.');
  return chunk.code;
}

export interface PwaOptions {
  root: string;
  buildId: string;
  alias: NonNullable<UserConfig['resolve']>['alias'];
}

export function kodaPwa(options: PwaOptions): Plugin {
  return {
    name: 'koda-pwa',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) =>
        html
          // The server sends the policy (L24 §5.3 rule 4). A second one here could only differ.
          .replace(/\s*<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, '')
          .replace(
            /<link\s+rel="icon"[^>]*>/,
            '<link rel="icon" href="./icon.svg" type="image/svg+xml" />\n' +
              `    <link rel="apple-touch-icon" sizes="${TOUCH.size}x${TOUCH.size}" href="./${TOUCH.src}" />\n` +
              // With the cookies of the person: a tunnel may ask for a sign-in before the Core.
              '    <link rel="manifest" href="./manifest.webmanifest" crossorigin="use-credentials" />\n' +
              '    <meta name="apple-mobile-web-app-title" content="Koda" />\n' +
              '    <meta name="theme-color" content="#000000" />',
          )
          .replace(
            /initial-scale=1\.0/,
            'initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content',
          ),
    },
    generateBundle: {
      order: 'post',
      async handler(_, bundle) {
        const emit = (fileName: string, source: string | Uint8Array) =>
          this.emitFile({ type: 'asset', fileName, source });
        emit('icon.svg', ICON);
        emit('manifest.webmanifest', `${JSON.stringify(MANIFEST, null, 2)}\n`);
        // As it is written: the same bytes for every build and every room (R4920).
        emit('frame.html', readFileSync(join(options.root, 'pwa/frame.html'), 'utf8'));
        for (const { src, size, drawing } of PICTURES)
          emit(src, await picture(drawing, size).removeAlpha().toBuffer());
        const pictures = PICTURES.map(({ src }) => src);
        const own = ['icon.svg', ...pictures, 'manifest.webmanifest', 'frame.html'];
        // Vite copies these after the bundle, so they are not in it.
        own.push(...readdirSync(join(options.root, 'public')));
        const files = [...new Set([...Object.keys(bundle), ...own])];
        const unserved = files.filter((name) => !SHELL_NAME.test(name));
        if (unserved.length > 0) this.error(`No server sends ${unserved.join(', ')}.`);
        emit('sw.js', await worker(options, files.sort()));
      },
    },
  };
}
