import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { releaseKey, sha512 } from '../../../test/fixtures/updater/feeds';
import { appImageInstaller } from './appimage';
import { fileUrl } from './names';
import { FILE, KEY, NAME, once, PAGE, server } from './updates.test-support';

let dir: string;
let app: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'koda-appimage-'));
  app = join(dir, 'Koda.AppImage');
  writeFileSync(app, 'the app of version 1.4.0', { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const offer = (bytes: Uint8Array = FILE, name = NAME) => ({
  version: '1.5.0',
  file: { url: name, sha512: sha512(bytes), size: bytes.byteLength },
});
function rig() {
  const web = server();
  const did: string[] = [];
  const url = fileUrl(PAGE, '1.5.0', NAME);
  web.put(url, FILE);
  web.put(`${url}.minisig`, KEY.sign(FILE, `koda 1.5.0 x64 ${NAME}`));
  const installer = appImageInstaller({
    ...{ open: web.open, page: PAGE, publicKey: KEY.publicKey, arch: 'x64', file: app },
    relaunch: (file) => void did.push(`relaunch ${file}`),
    quit: () => void did.push('quit'),
    log: (line) => void did.push(line),
  });
  const fetch = (from = offer()) =>
    installer.download(from, () => undefined, new AbortController().signal);
  return { web, url, installer, fetch, did };
}
const untouched = () => {
  expect(readFileSync(app, 'utf8')).toBe('the app of version 1.4.0');
  expect(readdirSync(dir)).toEqual(['Koda.AppImage']);
};

describe.skipIf(process.platform === 'win32')('an AppImage', () => {
  it('L29 AC 8: is checked, takes the name of the old one in one step, and starts', async () => {
    const { installer, fetch, did, web, url } = rig();
    expect(installer.onQuit).toBe(false);
    const from = offer();
    await fetch(from);
    // Until somebody says so, the app is the old one.
    expect(readFileSync(app, 'utf8')).toBe('the app of version 1.4.0');
    chmodSync(app, 0o750);
    const old = statSync(app).ino;
    await installer.prepare(from);
    expect(readFileSync(app)).toEqual(FILE);
    expect(statSync(app).mode & 0o777).toBe(0o750);
    expect(statSync(app).ino).not.toBe(old);
    installer.launch(true);
    expect(did).toEqual(['installed 1.5.0', `relaunch ${app}`, 'quit']);
    expect(readdirSync(dir)).toEqual(['Koda.AppImage']);
    expect(web.asked).toEqual([`${url}.minisig`, url]);
  });

  const old = Buffer.from('the genuine app of version 1.4.5');
  it.each<[string, (at: ReturnType<typeof rig>) => unknown, ReturnType<typeof offer>?]>([
    [
      'another key',
      ({ web, url }) =>
        web.put(`${url}.minisig`, releaseKey().sign(FILE, `koda 1.5.0 x64 ${NAME}`)),
    ],
    ['no signature', ({ web, url }) => web.routes.delete(`${url}.minisig`)],
    ['other bytes', ({ web, url }) => web.put(url, Buffer.from('the app of version 1.5.X'))],
    ['fewer bytes', ({ web, url }) => web.put(url, FILE.subarray(0, 9))],
    ['more bytes', ({ web, url }) => web.put(url, Buffer.concat([FILE, FILE]))],
    [
      'an older genuine version under this number',
      ({ web, url }) => {
        web.put(url, old);
        web.put(`${url}.minisig`, KEY.sign(old, 'koda 1.4.5 x64 Koda-1.4.5-x86_64.AppImage'));
      },
      offer(old),
    ],
    [
      'the signature for another processor',
      ({ web, url }) => web.put(`${url}.minisig`, KEY.sign(FILE, `koda 1.5.0 arm64 ${NAME}`)),
    ],
    [
      'the signature for another name',
      ({ web, url }) =>
        web.put(`${url}.minisig`, KEY.sign(FILE, 'koda 1.5.0 x64 koda_1.5.0_amd64.deb')),
    ],
    [
      'the comment of a feed',
      ({ web, url }) => web.put(`${url}.minisig`, KEY.sign(FILE, 'koda-feed stable 1.5.0 1')),
    ],
  ])('L29 AC 8: with %s is thrown away', async (_name, spoil, from) => {
    const at = rig();
    spoil(at);
    await expect(at.fetch(from)).rejects.toMatchObject({ code: 'update.verify_failed' });
    untouched();
  });

  it('L29 AC 8: that somebody changed after the check is not installed', async () => {
    const { installer, fetch } = rig();
    const from = offer();
    await fetch(from);
    const part = readdirSync(dir).find((name) => name !== 'Koda.AppImage');
    writeFileSync(join(dir, part ?? ''), 'the app of version 6.6.6');
    await expect(installer.prepare(from)).rejects.toMatchObject({ code: 'update.verify_failed' });
    untouched();
  });

  it('L29 §5.5: leaves nothing of a body that never ends, a cut or a stop', async () => {
    const at = rig();
    at.web.routes.set(at.url, () => ({
      status: 200,
      body: (async function* () {
        for (;;) yield await Promise.resolve(Buffer.alloc(1_000));
      })(),
    }));
    await expect(at.fetch()).rejects.toMatchObject({ code: 'update.verify_failed' });
    untouched();
    at.web.routes.set(at.url, () => ({
      status: 200,
      body: (async function* () {
        yield await Promise.resolve(FILE.subarray(0, 4));
        throw new Error('cut');
      })(),
    }));
    await expect(at.fetch()).rejects.toThrow('cut');
    untouched();
    const stop = new AbortController();
    at.web.routes.set(at.url, () => (stop.abort(), { status: 200, body: once(FILE) }));
    await expect(at.installer.download(offer(), () => undefined, stop.signal)).rejects.toThrow();
    untouched();
  });

  it.skipIf(process.getuid?.() === 0)(
    'L29 §6: in a folder that is not writable changes nothing',
    async () => {
      const at = rig();
      chmodSync(dir, 0o500);
      await expect(at.fetch()).rejects.toMatchObject({ code: 'EACCES' });
      chmodSync(dir, 0o700);
      untouched();
      expect(existsSync(app)).toBe(true);
    },
  );
});
