import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Library from 'electron-updater';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sha512 } from '../../../test/fixtures/updater/feeds';
import { libraryInstaller } from './library';
import { FILE, PAGE } from './updates.test-support';

const load = createRequire(import.meta.url);
const { NsisUpdater } = load('electron-updater') as typeof Library;
/** The part of the library that asks a server, with the client of Node in place of Electron's. */
const { HttpExecutor } = createRequire(load.resolve('electron-updater'))(
  'builder-util-runtime',
) as {
  HttpExecutor: new () => { doDownload(options: unknown, to: unknown, redirects: number): void };
};

const NAME = 'Koda-Setup-1.5.0-x64.exe';
let dir: string;
let web: Server;
let files: Map<string, Uint8Array>;
let asked: string[];
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'koda-library-'));
  files = new Map([[`/koda-test/koda/releases/download/v1.5.0/${NAME}`, FILE]]);
  asked = [];
  web = createServer(({ url = '' }, answer) => {
    asked.push(url);
    const body = files.get(url);
    answer.writeHead(body ? 200 : 404, body ? { 'content-length': body.byteLength } : {});
    answer.end(body);
  });
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
});
afterEach(async () => {
  await new Promise((resolve) => web.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

/** The real updater of Windows. Only the network, the app and the check of PowerShell are of the test. */
function rig(
  config = 'provider: generic\nupdaterCacheDirName: koda-updater\npublisherName:\n  - Koda\n',
) {
  const { port } = web.address() as AddressInfo;
  class Client extends HttpExecutor {
    createRequest(options: { hostname: string; path: string }, answer: never) {
      expect(options.hostname).toBe('github.com');
      return request({ host: '127.0.0.1', port, path: options.path }, answer);
    }
    download(
      url: URL,
      destination: string,
      options: { cancellationToken: { createPromise(run: unknown): Promise<string> } },
    ) {
      return options.cancellationToken.createPromise(
        (resolve: (file: string) => void, reject: (error: unknown) => void, onCancel: unknown) =>
          this.doDownload(
            { hostname: url.hostname, path: url.pathname, headers: {} },
            {
              ...{ destination, options, onCancel, responseHandler: null },
              callback: (error: unknown) => (error ? reject(error) : resolve(destination)),
            },
            0,
          ),
      );
    }
  }
  const configFile = join(dir, 'app-update.yml');
  writeFileSync(configFile, config);
  const updater = new NsisUpdater(null, {
    ...{ version: '1.4.0', name: 'Koda', isPackaged: true, appUpdateConfigPath: configFile },
    ...{ userDataPath: join(dir, 'user'), baseCachePath: join(dir, 'cache') },
    whenReady: () => Promise.resolve(),
    ...{ relaunch: vi.fn(), quit: vi.fn(), onQuit: vi.fn() },
  });
  Object.assign(updater, { httpExecutor: new Client() });
  const signer = vi.fn((names: string[]) => Promise.resolve(names[0] === 'Koda' ? null : 'no'));
  updater.verifyUpdateCodeSignature = signer;
  const lines: string[] = [];
  const discard = vi.fn(() => Promise.resolve());
  const installer = libraryInstaller({
    ...{ updater, platform: 'win32', configFile, page: PAGE, discard },
    log: (line) => void lines.push(line),
  });
  const offer = {
    version: '1.5.0',
    file: { url: NAME, sha512: sha512(FILE), size: FILE.byteLength },
  };
  const fetch = (from = offer) =>
    installer.download(from, () => undefined, new AbortController().signal);
  return { updater, installer, offer, fetch, signer, lines };
}
const pending = () => readdirSync(join(dir, 'cache/koda-updater/pending'));

it('L29 AC 8: the library asks for the file and for no feed, and has the signer checked', async () => {
  const { installer, fetch, offer, signer, updater } = rig();
  await fetch();
  expect(asked.filter((url) => !url.endsWith('.blockmap'))).toEqual([
    `/koda-test/koda/releases/download/v1.5.0/${NAME}`,
  ]);
  expect(asked.some((url) => url.includes('.yml'))).toBe(false);
  expect(signer).toHaveBeenCalledWith(['Koda'], expect.stringContaining(NAME));
  expect(pending()).toContain(NAME);
  await installer.prepare(offer);
  const leave = vi.spyOn(updater, 'quitAndInstall').mockReturnValue(undefined);
  installer.launch(true);
  expect(leave).toHaveBeenCalledWith(true, true);
});

it('L29 AC 5: other bytes than those of the feed end in an error, and nothing is installed', async () => {
  files.set(`/koda-test/koda/releases/download/v1.5.0/${NAME}`, Buffer.from('6.6.6'));
  const { fetch, installer, offer } = rig();
  await expect(fetch()).rejects.toMatchObject({ code: 'update.verify_failed' });
  await expect(installer.prepare(offer)).rejects.toMatchObject({ code: 'update.verify_failed' });
  expect(pending()).not.toContain(NAME);
});

it('L29 §5.5: an installer of another signer is refused, and one whose signer nobody checks too', async () => {
  const other = rig('updaterCacheDirName: koda-updater\npublisherName: [Somebody]\n');
  await expect(other.fetch()).rejects.toMatchObject({ code: 'update.verify_failed' });
  expect(pending()).not.toContain(NAME);
  asked.length = 0;
  for (const config of [
    'updaterCacheDirName: koda-updater\n',
    'updaterCacheDirName: koda-updater\npublisherName: ["  "]\n',
    'a: [',
    '',
  ]) {
    const at = rig(config);
    await expect(at.fetch(), config).rejects.toMatchObject({ code: 'update.verify_failed' });
    expect(at.signer).not.toHaveBeenCalled();
    expect(at.lines).toEqual(['app-update.yml does not say who signs Koda']);
  }
  expect(asked).toEqual([]);
});

it('L29 AC 10: the library allows no older version and decides nothing by itself', async () => {
  const { updater, fetch, offer } = rig();
  await fetch();
  expect({
    older: updater.allowDowngrade,
    channel: updater.channel,
    auto: updater.autoDownload,
    onQuit: updater.autoInstallOnAppQuit,
    web: updater.disableWebInstaller,
  }).toEqual({ older: false, channel: null, auto: false, onQuit: false, web: true });
  await expect(fetch({ ...offer, version: '1.3.0' })).rejects.toMatchObject({
    code: 'update.not_available',
  });
});

it('L29 §5.5: a file that changed after the download is not installed', async () => {
  const { fetch, installer, offer } = rig();
  await fetch();
  writeFileSync(join(dir, 'cache/koda-updater/pending', NAME), '6.6.6');
  await expect(installer.prepare(offer)).rejects.toMatchObject({ code: 'update.verify_failed' });
});
