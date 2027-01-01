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

it('L24 §5.12: has its icon as pictures, for the home screens that take no SVG', async () => {
  const html = files.get('index.html') ?? '';
  const { icons } = JSON.parse(files.get('manifest.webmanifest') ?? '{}') as {
    icons: { src: string; sizes: string; type: string }[];
  };
  const touch = /rel="apple-touch-icon" href="\.\/([^"]+)"/.exec(html)?.[1] ?? '';
  const pictures = icons.filter(({ type }) => type === 'image/png');
  expect(pictures.map(({ sizes }) => sizes)).toEqual(['192x192', '512x512']);
  for (const [name, sizes] of [
    [touch, '180x180'],
    ...pictures.map((icon) => [icon.src.slice(2), icon.sizes] as const),
  ] as const) {
    const image = sharp(Buffer.from(files.get(name) ?? '', 'latin1'));
    const { format, width, height, hasAlpha } = await image.metadata();
    expect([format, `${width}x${height}`, hasAlpha]).toEqual(['png', sizes, false]);
    // The eyes are light on a violet bot and the ground is dark, so it is the drawing and not an empty picture.
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) =>
      data[(Math.round(y * height) * width + Math.round(x * width)) * info.channels] ?? 0;
    const [left, right] = [at(11.5 / 32, 13 / 32), at(20.5 / 32, 13 / 32)];
    expect(Math.min(left, right)).toBeGreaterThan(200);
    expect([at(0.5, 0.6) < 180, at(0.05, 0.5)]).toEqual([true, 22]);
  }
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
