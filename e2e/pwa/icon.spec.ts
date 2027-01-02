import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { get } from 'node:https';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { TEST_TLS } from '../../test/fake-provider-http';
import { expect, test } from './fixtures';
import { installRelay } from './relay';

/** What goes on the home screen (L24 §5.12), from a real Core and from the packed relay. */

const SHELL = resolve(import.meta.dirname, '../../out/pwa');

/** As the system of a phone asks: no cookie, no service worker and no page around it. */
function ask(url: URL) {
  return new Promise<{ status: number | undefined; type: string | undefined; body: Buffer }>(
    (done, failed) => {
      const { host, hostname, port, pathname } = url;
      get(
        {
          ...{ host: '127.0.0.1', port, path: pathname, headers: { Host: host } },
          ...{ servername: hostname, ca: TEST_TLS.cert, agent: false },
        },
        (answer) => {
          const parts: Buffer[] = [];
          answer.on('data', (part: Buffer) => parts.push(part));
          answer.on('error', failed);
          answer.on('end', () =>
            done({
              ...{ status: answer.statusCode, type: answer.headers['content-type'] },
              body: Buffer.concat(parts),
            }),
          );
        },
      ).on('error', failed);
    },
  );
}

interface Manifest {
  start_url: string;
  icons: { src: string; sizes: string; type: string }[];
}

/** Reads the page and follows its links, as a browser does before it asks for the home screen. */
async function addedFrom(page: URL) {
  const start = await ask(page);
  expect([start.status, start.type]).toEqual([200, 'text/html; charset=utf-8']);
  const linked = (rel: string) => {
    const link = new RegExp(`<link rel="${rel}"[^>]*href="([^"]+)"`).exec(start.body.toString());
    return new URL(link?.[1] ?? 'no-link', page);
  };
  const manifest = await ask(linked('manifest'));
  expect([manifest.status, manifest.type]).toEqual([200, 'application/manifest+json']);
  const { icons, start_url } = JSON.parse(manifest.body.toString()) as Manifest;
  expect((await ask(new URL(start_url, linked('manifest')))).body).toEqual(start.body);

  const pictures = [
    { at: linked('apple-touch-icon'), sizes: '180x180', type: 'image/png' },
    ...icons.map(({ src, ...icon }) => ({ at: new URL(src, linked('manifest')), ...icon })),
  ];
  expect(pictures.length).toBeGreaterThan(4);
  for (const { at, sizes, type } of pictures) {
    const picture = await ask(at);
    expect([picture.status, picture.type], at.pathname).toEqual([200, type]);
    const { format, width, height } = await sharp(picture.body).metadata();
    expect([`image/${format}`, `${width}x${height}`], at.pathname).toEqual([type, sizes]);
    const name = at.pathname.split('/').at(-1) ?? '';
    expect(picture.body).toEqual(await readFile(join(SHELL, name)));
  }
}

test('R5875: a phone gets every picture of the home screen from the Core', async ({
  direct: { front },
}) => {
  await addedFrom(new URL('/', front.origin));
  // The address of the code, which is where most people add the app.
  await addedFrom(new URL('/pair', front.origin));
});

test('R5875: a phone gets them from the relay too, inside its room', async () => {
  const relay = await installRelay();
  const room = randomBytes(32).toString('base64url');
  const running = await relay.run([room], relay.port);
  try {
    const inside = `https://${TEST_TLS.host}:${relay.port.toString()}/r/${room}/`;
    await addedFrom(new URL(inside));
    await addedFrom(new URL('pair', inside));
  } finally {
    await running.stop();
    relay.remove();
  }
});
