import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { beforeAll, expect, it } from 'vitest';
import { SHELL_NAME, buildIdOf } from '../../scripts/vite-koda-pwa';
import { tempDir } from '../../src/core/kernel/testing';

/** `pnpm build:pwa` (L30 §5.12), once, into a folder of its own. */

const ROOT = resolve(import.meta.dirname, '../..');
let files: Map<string, string>;
beforeAll(async () => {
  const { path, cleanup } = tempDir('koda-pwa-');
  await promisify(execFile)(process.execPath, ['scripts/build-pwa.mjs', path], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', KODA_BUILD_ID: 'release-7' },
  });
  files = new Map(
    readdirSync(path, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = join(entry.parentPath, entry.name);
        const name = file.slice(path.length + 1).replaceAll('\\', '/');
        return [name, readFileSync(file, 'latin1')];
      }),
  );
  return cleanup;
}, 120_000);

it('L30 §5.12: has every file of the shell under a name that the Core and the relay serve', () => {
  expect([...files.keys()]).toEqual(
    expect.arrayContaining([
      'index.html',
      'sw.js',
      'manifest.webmanifest',
      'icon.svg',
      'frame.html',
    ]),
  );
  expect([...files.keys()].filter((name) => !SHELL_NAME.test(name))).toEqual([]);
  // The worker keeps all of them. The bundler writes the list as one text or as many.
  const names = new Set((files.get('sw.js') ?? '').split(/["'`,]/));
  for (const name of files.keys()) if (name !== 'sw.js') expect(names, name).toContain(name);
});

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}
const iconsOf = () =>
  (JSON.parse(files.get('manifest.webmanifest') ?? '{}') as { icons: Icon[] }).icons;
/** The link of the page with this `rel`, as a browser reads it. */
const linkOf = (rel: string) => {
  const [link = ''] =
    (files.get('index.html') ?? '').match(new RegExp(`<link rel="${rel}"[^>]*>`)) ?? [];
  return (name: string) => new RegExp(`${name}="([^"]*)"`).exec(link)?.[1];
};
async function drawn(name: string) {
  const image = sharp(Buffer.from(files.get(name.replace('./', '')) ?? '', 'latin1'));
  const { format, width, height, hasAlpha } = await image.metadata();
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  /** The colour at this part of the width and of the height. */
  const at = (x: number, y: number) => {
    const first = (Math.floor(y * height) * width + Math.floor(x * width)) * info.channels;
    return [...data.subarray(first, first + 3)];
  };
  return { facts: [format, `${width}x${height}`, hasAlpha], width, at };
}

it('R5875: offers pictures that iOS and Android both take, each for one purpose', () => {
  // Safari takes no icon at all from a list that has an SVG in it, and passes over every one that is
  // also maskable. So the picture for every place comes first and has that purpose only.
  expect(iconsOf().map(({ type, purpose, sizes }) => [type, purpose, sizes])).toEqual([
    ['image/png', 'any', '192x192'],
    ['image/png', 'any', '512x512'],
    ['image/png', 'maskable', '192x192'],
    ['image/png', 'maskable', '512x512'],
  ]);
  expect(linkOf('apple-touch-icon')('sizes')).toBe('180x180');
  expect(files.get('index.html')).toContain(
    '<meta name="apple-mobile-web-app-title" content="Koda" />',
  );
});

it('R5875: gets its manifest also through a tunnel that asks for a sign-in', () => {
  // Without this a browser asks for the manifest without the cookies of the person.
  expect(linkOf('manifest')('crossorigin')).toBe('use-credentials');
});

it('L24 §5.12: each picture is the logo of Koda, opaque to its edge', async () => {
  const touch = linkOf('apple-touch-icon');
  for (const [name, sizes] of [
    [touch('href') ?? '', touch('sizes')],
    ...iconsOf().map((icon) => [icon.src, icon.sizes] as const),
  ] as const) {
    const { facts, at } = await drawn(name);
    expect(facts, name).toEqual(['png', sizes, false]);
    // The ground of the logo, which the start of the app on Android has around it too.
    for (const [x, y] of [
      [0, 0],
      [0.99, 0],
      [0, 0.99],
      [0.99, 0.99],
    ] as const)
      expect(at(x, y), name).toEqual([22, 22, 22]);
    // Violet between two light eyes.
    const [red = 0, green = 0, blue = 0] = at(0.5, 0.6);
    expect([blue > red, red > green, green < 180], name).toEqual([true, true, true]);
    for (const x of [0.38, 0.62]) expect(Math.min(...at(x, 0.42)), name).toBeGreaterThan(180);
  }
  const manifest = JSON.parse(files.get('manifest.webmanifest') ?? '{}') as Record<string, unknown>;
  expect(manifest['background_color']).toBe('#161616');
});

it('R5876: a launcher cuts nothing off the bot, whatever its shape', async () => {
  const reach = async (purpose: string) => {
    const icon = iconsOf().find((one) => one.purpose === purpose && one.sizes === '512x512');
    const { at } = await drawn(icon?.src ?? '');
    let far = 0;
    for (let x = 0; x < 1; x += 1 / 256)
      for (let y = 0; y < 1; y += 1 / 256)
        if (Math.max(...at(x, y)) > 40) far = Math.max(far, Math.hypot(x - 0.5, y - 0.5));
    return far;
  };
  const [any, maskable] = [await reach('any'), await reach('maskable')];
  // The safe zone is a circle with 0.4 of the width as its radius, and launchers add a border to it.
  expect(maskable).toBeLessThan(0.33);
  expect(maskable).toBeGreaterThan(0.28);
  expect(any).toBeGreaterThan(maskable);
});

it('L24 §5.12: has the frame page as it is written, with no address and nothing of the build', () => {
  const page = files.get('frame.html') ?? '';
  expect(page).toBe(readFileSync(join(ROOT, 'src/renderer/pwa/frame.html'), 'latin1'));
  expect(page).not.toMatch(/(?:src|href)=|https?:|release-7/);
});

it('L24 §5.8: works at any path, so each address in it is relative', () => {
  const html = files.get('index.html') ?? '';
  const addresses = [...html.matchAll(/(?:src|href)="([^"]*)"/g)].map(([, at]) => at ?? '');
  expect(addresses.length).toBeGreaterThan(3);
  expect(addresses.filter((at) => !at.startsWith('./'))).toEqual([]);
  expect(html).not.toContain('Content-Security-Policy');
  const manifest = JSON.parse(files.get('manifest.webmanifest') ?? '{}') as Record<string, unknown>;
  expect(manifest).toMatchObject({ start_url: './', scope: './' });
});

it('L30 §5.1: knows its build and has no mock, no dev attach and no validator in it', () => {
  const all = [...files.values()].join('\n');
  expect(all).toContain('release-7');
  for (const word of ['KODA_MOCK_CORE_SENTINEL', '__koda/attach', 'ZodError'])
    expect(all, word).not.toContain(word);
  expect(buildIdOf({})).toBe('dev');
});
