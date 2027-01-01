import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserBuild } from '@koda/contracts/browser-builds';
import { TEST_TLS } from '../../../../test/fake-provider-http/tunnel';
import { createEgressProxy, createPinnedDownload, randomToken } from '../../egress-proxy';
import { FakeClock } from '../../kernel';
import { settleOnClock, tempDir, testKernel } from '../../kernel/testing';
import { openZipEntry, readZipDirectory, writeZip } from '../../storage';
import { createInstaller, type InstallerDeps } from './install';

const REVISION = '1243';
const URL_ = `https://${TEST_TLS.host}/chrome.zip`;
const MIRROR = `https://${TEST_TLS.host}/mirror.zip`;

let t: ReturnType<typeof tempDir>;
let bytes: Buffer;
let server: Server;
let requests: string[];
let answer: (message: IncomingMessage, reply: ServerResponse) => void;
let proxy: ReturnType<typeof createEgressProxy>;
let build: BrowserBuild | undefined;
let changes: number;
let clock: FakeClock;

const root = () => join(t.path, 'ms-playwright');
const nothingLeft = () => {
  expect(existsSync(root()) ? readdirSync(root()) : []).toEqual([]);
  const work = join(t.path, 'browser-install');
  expect(existsSync(work) ? readdirSync(work) : []).toEqual([]);
};

function installer(over: Partial<InstallerDeps> = {}) {
  const k = testKernel();
  return createInstaller({
    root: root(),
    temporaryRoot: join(t.path, 'browser-install'),
    platform: 'linux',
    arch: 'x64',
    revision: () => REVISION,
    build: () => build,
    engine: () => 'playwright-chromium',
    channel: () => null,
    download: createPinnedDownload({ egress: proxy, owner: 'browser-install', ca: TEST_TLS.cert }),
    zip: { list: readZipDirectory, open: openZipEntry },
    launches: () => Promise.resolve(true),
    onChange: () => (changes += 1),
    clock,
    ids: k.ids,
    logger: k.logger,
    ...over,
  });
}
const signal = () => new AbortController().signal;
const reason = (code: string) => ({
  code: 'computer.install_failed',
  messageRef: { params: { reason: code } },
});

/** A small archive in the layout of Chromium. Its executable is a stand-in. */
beforeEach(async () => {
  t = tempDir();
  const archive = join(t.path, 'fixture.zip');
  await writeZip(archive, [
    { name: 'chrome-linux64/chrome', bytes: Buffer.from('#!/bin/sh\n'), mode: 0o100755 },
    { name: 'chrome-linux64/icudtl.dat', bytes: Buffer.alloc(300_000, 7) },
  ]);
  bytes = readFileSync(archive);
  build = {
    revision: REVISION,
    url: URL_,
    mirrorUrl: MIRROR,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  requests = [];
  changes = 0;
  clock = new FakeClock();
  answer = (_message, reply) => reply.end(bytes);
  server = createServer({ key: TEST_TLS.key, cert: TEST_TLS.cert }, (message, reply) => {
    requests.push(message.url ?? '');
    answer(message, reply);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  proxy = createEgressProxy({
    policy: { decide: () => ({ allow: false, reason: 'not_allowed', hostClass: 'fetch-only' }) },
    approvals: { raise: () => undefined },
    events: { blocked: () => undefined },
    // The host of the fixture has no address, so each connection goes to the local server.
    dialer: {
      connect: () =>
        new Promise<Socket>((resolve) => {
          const { port } = server.address() as AddressInfo;
          const socket = connect({ host: '127.0.0.1', port }, () => resolve(socket));
        }),
    },
    token: randomToken,
    logger: testKernel().logger,
  });
});
afterEach(async () => {
  await proxy.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  t.cleanup();
});

describe('the installation of Chromium (L23 §4.2, §5.1)', () => {
  it('L23 AC 21: the right archive installs, with its revision in the marker', async () => {
    const launches = vi.fn(() => Promise.resolve(true));
    const i = installer({ launches });
    expect(i.status()).toMatchObject({ engineInstalled: false, installable: true });
    const { executablePath } = await i.ready();
    expect(executablePath).toBe(join(root(), 'chromium-1243/chrome-linux64/chrome'));
    expect(readFileSync(join(root(), 'chromium-1243/INSTALLATION_COMPLETE'), 'utf8')).toBe('1243');
    expect(i.status()).toMatchObject({
      engineInstalled: true,
      installing: null,
      installFailed: false,
    });
    expect(launches).toHaveBeenCalledTimes(1);
    expect(requests).toEqual(['/chrome.zip']);
    expect(changes).toBeGreaterThan(2);
    expect(readdirSync(join(t.path, 'browser-install'))).toEqual([]);
    await i.ready();
    expect(requests).toHaveLength(1);
  });

  it('L23 AC 21: another revision in the marker is not an engine, and it is replaced', async () => {
    const folder = join(root(), 'chromium-1243');
    mkdirSync(join(folder, 'chrome-linux64'), { recursive: true });
    mkdirSync(join(root(), 'chromium-1100'));
    writeFileSync(join(folder, 'chrome-linux64/chrome'), 'old');
    const i = installer();
    for (const text of ['1242', '', '12430']) {
      writeFileSync(join(folder, 'INSTALLATION_COMPLETE'), text);
      expect(i.status().engineInstalled, text).toBe(false);
    }
    await i.install(signal());
    expect(readFileSync(join(folder, 'chrome-linux64/chrome'), 'utf8')).toBe('#!/bin/sh\n');
    expect(readdirSync(root())).toEqual(['chromium-1243']);
  });

  it('L23 AC 21: one changed byte fails, leaves nothing and is not tried again', async () => {
    const wrong = Buffer.from(bytes);
    wrong[1_000] = (wrong[1_000] ?? 0) ^ 1;
    answer = (_message, reply) => reply.end(wrong);
    const launches = vi.fn(() => Promise.resolve(true));
    const i = installer({ launches });
    await expect(i.ready()).rejects.toMatchObject(reason('checksum'));
    nothingLeft();
    expect(i.status()).toMatchObject({ engineInstalled: false, installFailed: true });
    expect(i.failure()).toBe('checksum');
    await expect(i.ready()).rejects.toMatchObject(reason('checksum'));
    expect(requests).toEqual(['/chrome.zip']);
    expect(launches).not.toHaveBeenCalled();
    // The person may try again, from the start.
    answer = (_message, reply) => reply.end(bytes);
    await i.install(signal());
    expect(i.status()).toMatchObject({ engineInstalled: true, installFailed: false });
  });

  it.each([
    ['one byte less', () => bytes.subarray(0, -1)],
    ['one byte more', () => Buffer.concat([bytes, Buffer.from('x')])],
  ])('%s fails', async (_title, body) => {
    answer = (_message, reply) => reply.end(body());
    await expect(installer().ready()).rejects.toMatchObject(reason('checksum'));
    nothingLeft();
  });

  it('uses the mirror when the first server does not answer, also over a redirect', async () => {
    answer = (message, reply) => {
      if (message.url === '/chrome.zip') return reply.writeHead(503).end();
      if (message.url === '/mirror.zip') return reply.writeHead(302, { location: '/stored' }).end();
      return reply.end(bytes);
    };
    await installer().ready();
    expect(requests).toEqual(['/chrome.zip', '/mirror.zip', '/stored']);
  });

  /** Both servers were asked `rounds` times, and the wait after it began. */
  async function asked(rounds: number) {
    await vi.waitFor(() => expect(requests).toHaveLength(rounds * 2));
    await vi.waitFor(() => expect(clock.pendingTimers()).toBe(1));
  }
  const cut = (_message: IncomingMessage, reply: ServerResponse) => {
    reply.writeHead(200, { 'content-length': bytes.length });
    reply.write(bytes.subarray(0, 100), () => reply.destroy());
  };

  it('tries again after 2, 8 and 30 seconds when both servers cut the connection, then fails', async () => {
    answer = cut;
    const i = installer();
    const outcome = expect(i.ready()).rejects.toMatchObject(reason('download'));
    for (const [n, ms] of [2_000, 8_000, 30_000].entries()) {
      await asked(n + 1);
      clock.advance(ms - 1);
      expect(clock.pendingTimers()).toBe(1);
      expect(i.status()).toMatchObject({ installing: { pct: 0 }, installFailed: false });
      clock.advance(1);
    }
    await outcome;
    expect(requests).toEqual(Array(4).fill(['/chrome.zip', '/mirror.zip']).flat());
    expect(clock.pendingTimers()).toBe(0);
    nothingLeft();
  });

  it('installs when a server answers again', async () => {
    answer = cut;
    const i = installer();
    const work = i.ready();
    await asked(1);
    answer = (_message, reply) => reply.end(bytes);
    clock.advance(2_000);
    await work;
    expect(requests).toEqual(['/chrome.zip', '/mirror.zip', '/chrome.zip']);
    expect(i.status().engineInstalled).toBe(true);
  });

  it('a wrong file ends it at once, also after a network failure', async () => {
    answer = cut;
    const outcome = expect(installer().ready()).rejects.toMatchObject(reason('checksum'));
    await asked(1);
    answer = (_message, reply) => reply.end(bytes.subarray(1));
    clock.advance(2_000);
    await outcome;
    expect(requests).toHaveLength(3);
    expect(clock.pendingTimers()).toBe(0);
  });

  it('a cancel ends the wait between two tries', async () => {
    answer = cut;
    const control = new AbortController();
    const outcome = expect(installer().install(control.signal)).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
    await asked(1);
    control.abort();
    await outcome;
    expect(clock.pendingTimers()).toBe(0);
    expect(requests).toHaveLength(2);
    nothingLeft();
  });

  it('a file that cannot be written is not tried again', async () => {
    // A folder in the place of the archive stands for a disk that takes no more.
    const download: InstallerDeps['download'] = async (url) => {
      requests.push(url);
      const [work = ''] = readdirSync(join(t.path, 'browser-install'));
      mkdirSync(join(t.path, 'browser-install', work, 'archive.zip'), { recursive: true });
      return { body: Readable.from([bytes]), close: () => Promise.resolve() };
    };
    await expect(installer({ download }).ready()).rejects.toMatchObject(reason('download'));
    expect(requests).toEqual([URL_]);
    expect(clock.pendingTimers()).toBe(0);
    nothingLeft();
  });

  it('refuses a move to plain http', async () => {
    answer = (_message, reply) =>
      reply.writeHead(302, { location: `http://${TEST_TLS.host}/x` }).end();
    await expect(
      settleOnClock(clock, installer().ready(), { stepMs: 1_000, maxMs: 60_000 }),
    ).rejects.toMatchObject(reason('download'));
  });

  it('fails when the browser does not start, and leaves nothing', async () => {
    const launches = () => Promise.reject(new Error('no libnss3'));
    await expect(installer({ launches }).ready()).rejects.toMatchObject(reason('launch'));
    nothingLeft();
  });

  it('fails when the disk is full, and leaves nothing', async () => {
    const full = () => {
      throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    };
    const i = installer({ zip: { list: readZipDirectory, open: full } });
    await expect(i.ready()).rejects.toMatchObject(reason('unpack'));
    nothingLeft();
  });

  it('a cancel ends the download and leaves nothing, and is no failure', async () => {
    const control = new AbortController();
    answer = (_message, reply) => {
      reply.writeHead(200, { 'content-length': bytes.length });
      reply.write(bytes.subarray(0, 100_000), () => control.abort());
    };
    const i = installer();
    await expect(i.install(control.signal)).rejects.toMatchObject({ code: 'rpc.cancelled' });
    nothingLeft();
    expect(i.status()).toMatchObject({ installFailed: false, installing: null });
  });

  /** A server that sends the file when the test says so. */
  function slowly() {
    const replies: ServerResponse[] = [];
    answer = (_message, reply) => {
      reply.writeHead(200, { 'content-length': bytes.length });
      reply.write(bytes.subarray(0, 100), () => replies.push(reply));
    };
    return {
      started: () => vi.waitFor(() => expect(replies).toHaveLength(1)),
      finish: () => replies[0]?.end(bytes.subarray(100)),
    };
  }

  it('a caller that leaves gets rpc.cancelled at once, and the work goes on for the other', async () => {
    const server = slowly();
    const i = installer();
    const control = new AbortController();
    const one = i.install(control.signal);
    const two = i.ready();
    expect(i.status().installing).toEqual({ pct: 0 });
    await server.started();
    control.abort();
    await expect(one).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(i.status().installing).not.toBeNull();
    server.finish();
    await two;
    expect(requests).toHaveLength(1);
    expect(i.status()).toMatchObject({ engineInstalled: true, installFailed: false });
  });

  it('a caller who comes while a cancelled installation ends gets a new one', async () => {
    const server = slowly();
    const i = installer();
    const control = new AbortController();
    const one = i.install(control.signal);
    await server.started();
    control.abort();
    answer = (_message, reply) => reply.end(bytes);
    const two = i.ready();
    await expect(one).rejects.toMatchObject({ code: 'rpc.cancelled' });
    await two;
    expect(requests).toHaveLength(2);
    expect(i.status()).toMatchObject({ engineInstalled: true });
  });

  it('a signal that is over before the start asks for nothing', async () => {
    const i = installer();
    await expect(i.install(AbortSignal.abort())).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(requests).toEqual([]);
    expect(changes).toBe(0);
  });

  it('a build for another revision, or none, offers nothing to install', async () => {
    build = build && { ...build, revision: '1242' };
    expect(installer().status().installable).toBe(false);
    await expect(installer().ready()).rejects.toMatchObject(reason('unavailable'));
    build = undefined;
    await expect(installer().install(signal())).rejects.toMatchObject(reason('unavailable'));
    expect(requests).toEqual([]);
  });

  it('Chrome and Edge need no download', async () => {
    const channel = (name: string) => (name === 'chrome' ? '/opt/google/chrome/chrome' : null);
    const i = installer({ engine: () => 'chrome', channel });
    expect(await i.ready()).toEqual({ executablePath: '/opt/google/chrome/chrome' });
    expect(i.status().channels).toEqual(['chrome']);
    await expect(installer({ engine: () => 'msedge', channel }).ready()).rejects.toMatchObject(
      reason('unavailable'),
    );
  });

  it('stop ends a running installation and waits for its files', async () => {
    answer = (_message, reply) => {
      reply.writeHead(200, { 'content-length': bytes.length }).write(bytes.subarray(0, 10));
    };
    const i = installer();
    const work = i.ready();
    work.catch(() => undefined);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    const stopping = i.stop();
    const late = expect(i.ready()).rejects.toMatchObject({ code: 'rpc.cancelled' });
    await stopping;
    await late;
    await expect(work).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(requests).toHaveLength(1);
    nothingLeft();
  });
});
