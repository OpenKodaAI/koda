import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeMainClock } from '../fake-core.test-support';
import { deleteOldDumps } from './dumps';
import { createCrashReports, type CrashDeps } from './index';
import type { Post } from './sender';
import { testDump } from './testing';

const NOW = 1_760_000_000_000;
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A server of this computer that speaks as Sentry does, and keeps all that comes. */
async function fakeSentry(answer: () => number | 'waits' = () => 200) {
  const got: { url: string; headers: IncomingMessage['headers']; body: string }[] = [];
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      const { url = '', headers } = request;
      got.push({ url, headers, body: Buffer.concat(parts).toString('utf8') });
      const status = answer();
      if (status !== 'waits') response.writeHead(status).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return { got, dsn: `http://key1@127.0.0.1:${port}/7` };
}

/** What Electron's session does in the app. */
const post = vi.fn<Post>(async (url, headers, body, signal) => {
  const answer = await fetch(url, { method: 'POST', headers, body, signal, redirect: 'error' });
  return { status: answer.status };
});

function setup(over: Partial<CrashDeps> = {}) {
  post.mockClear();
  const root = mkdtempSync(join(tmpdir(), 'koda-crash-'));
  const clock = new FakeMainClock();
  clock.setWall(NOW);
  const lines: string[] = [];
  const dir = join(root, 'crash');
  const crashpad = join(root, 'Crashpad');
  mkdirSync(join(crashpad, 'pending'), { recursive: true });
  const deps: CrashDeps = {
    ...{ clock, dir, crashpad, post, defaultDsn: undefined, log: (line) => void lines.push(line) },
    run: {
      ...{ version: '1.4.0', electron: '45.7.0', node: '24.11.1', channel: 'stable' },
      ...{ track: 'signed', contractVersion: '0.12.0', schemaVersion: null },
    },
    system: { platform: 'linux', release: '6.8.0', arch: 'x64' },
    ...over,
  };
  const start = (more: Partial<CrashDeps> = {}) => {
    const reports = createCrashReports({ ...deps, ...more });
    closers.push(() => reports.stop());
    return reports;
  };
  const crash = (name: string, dump: Parameters<typeof testDump>[0], at = clock.now()) => {
    const file = join(crashpad, 'pending', `${name}.dmp`);
    writeFileSync(file, testDump({ at: at / 1_000, ...dump }));
    utimesSync(file, at / 1_000, at / 1_000);
  };
  const outbox = () => (existsSync(join(dir, 'outbox')) ? readdirSync(join(dir, 'outbox')) : []);
  return { clock, dir, crashpad, start, crash, outbox, lines };
}
const eventOf = (body: string) =>
  JSON.parse(body.split('\n')[2] ?? '') as {
    release: string;
    contexts: { koda: { process: string; uptime: string } };
    tags: Record<string, string>;
    exception: { values: [{ type: string; stacktrace: { frames: { module: string }[] } }] };
  };

describe('crash reports in main', () => {
  it('L29 AC 16: off, a crash writes nothing and sends nothing', async () => {
    const { dsn, got } = await fakeSentry();
    const t = setup({ defaultDsn: dsn });
    const reports = t.start();
    t.crash('one', {});
    // Before the Core has told the setting, and after it said no.
    expect(await reports.status()).toEqual({ queued: 0 });
    await reports.configure({ enabled: false, endpoint: dsn });
    t.clock.advance(7 * 86_400_000);
    expect([existsSync(t.dir), got.length, post.mock.calls.length]).toEqual([false, 0, 0]);
    expect(readdirSync(join(t.crashpad, 'pending'))).toEqual(['one.dmp']);
  });

  it('L29 AC 16: on, one report of each crash arrives, with modules and no memory of it', async () => {
    const { dsn, got } = await fakeSentry();
    const t = setup();
    t.crash('before', { pid: 1 });
    t.clock.advance(1_000);
    const first = t.start();
    await first.configure({ enabled: true, endpoint: dsn });
    first.coreStarted({ pid: 77, safeMode: true });
    t.clock.advance(60_000);
    t.crash('core', { pid: 77, kind: 'utility' });
    t.crash('page', { pid: 78, kind: 'renderer', started: t.clock.now() / 1_000 - 7_200 });
    await first.stop();
    expect(got).toEqual([]);

    // The next start is the one of a newer version.
    t.clock.advance(5_000);
    const second = t.start({
      run: {
        ...{ version: '1.5.0', electron: '46.0.0', node: '24.12.0', channel: 'stable' },
        ...{ track: 'signed', contractVersion: '0.13.0', schemaVersion: null },
      },
    });
    await second.configure({ enabled: true, endpoint: dsn });
    await vi.waitFor(() => expect(got).toHaveLength(2));
    const events = got.map(({ body }) => eventOf(body));
    const [core, page] = [
      events.find((event) => event.contexts.koda.process === 'core'),
      events.find((event) => event.contexts.koda.process === 'renderer'),
    ];
    expect([core?.release, core?.tags['safeMode'], core?.tags['contractVersion']]).toEqual([
      ...['koda@1.4.0', 'true', '0.12.0'],
    ]);
    expect([page?.tags['safeMode'], page?.contexts.koda.uptime]).toEqual(['false', '1-8h']);
    expect(page?.exception.values[0]).toMatchObject({
      type: 'native_0xb',
      stacktrace: { frames: [{ module: 'libc.so.6' }, { module: 'koda' }] },
    });
    for (const { url, headers, body } of got) {
      expect([url, headers['content-type']]).toEqual([
        ...['/api/7/envelope/', 'application/x-sentry-envelope'],
      ]);
      expect(body).not.toMatch(/CANARY|MDMP/);
      expect(body.length).toBeLessThan(4_096);
    }
    await vi.waitFor(() => expect(t.outbox()).toEqual([]));
    expect(await second.status()).toMatchObject({ queued: 0, lastSentAt: expect.any(String) });
    await second.stop();

    // Nobody sends a crash twice.
    const third = t.start();
    await third.configure({ enabled: true, endpoint: dsn });
    await third.stop();
    expect(got).toHaveLength(2);
  });

  it('L29 AC 16: turned off, the outbox is empty at once, also with a send on its way', async () => {
    const { dsn, got } = await fakeSentry(() => 'waits');
    const t = setup();
    const first = t.start();
    await first.configure({ enabled: true, endpoint: dsn });
    await first.stop();
    for (const name of ['a', 'b', 'c']) t.crash(name, {});
    const second = t.start();
    await second.configure({ enabled: true, endpoint: dsn });
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect((await second.status()).queued).toBe(3);
    await second.configure({ enabled: false, endpoint: dsn });
    expect([t.outbox(), readdirSync(t.dir)]).toEqual([[], []]);
    expect(await second.status()).toEqual({ queued: 0 });
    t.clock.advance(7 * 86_400_000);
    expect(got).toHaveLength(1);

    // Turned on again: what crashed while it was off stays here.
    await second.configure({ enabled: true, endpoint: dsn });
    expect(t.outbox()).toEqual([]);
  });

  it('L29 AC 16: an "off" between two "on" is done, and one sender is left', async () => {
    const { dsn, got } = await fakeSentry(() => 503);
    const t = setup();
    const first = t.start();
    await first.configure({ enabled: true, endpoint: dsn });
    await first.stop();
    t.crash('a', {});
    t.clock.advance(1_000);
    const reports = t.start();
    void reports.configure({ enabled: true, endpoint: dsn });
    void reports.configure({ enabled: false, endpoint: dsn });
    await reports.configure({ enabled: true, endpoint: dsn });
    t.clock.advance(7 * 86_400_000);
    expect([t.outbox(), got.length]).toEqual([[], 0]);
  });

  it('L29 §6: tells what the server said, or that nobody answered', async () => {
    const { dsn } = await fakeSentry(() => 403);
    const t = setup();
    const first = t.start();
    await first.configure({ enabled: true, endpoint: dsn });
    await first.stop();
    t.crash('a', {});
    const reports = t.start();
    await reports.configure({ enabled: true, endpoint: dsn });
    await vi.waitFor(async () =>
      expect(await reports.status()).toEqual({ queued: 1, lastError: { status: 403 } }),
    );
    // A port of this computer where nobody listens.
    await reports.configure({ enabled: true, endpoint: 'http://key1@127.0.0.1:9/7' });
    await vi.waitFor(async () =>
      expect(await reports.status()).toEqual({ queued: 1, lastError: { status: null } }),
    );
  });

  it('L29 §5.9.2: without an address a report waits, and the address of the build is one', async () => {
    const { dsn, got } = await fakeSentry();
    const t = setup();
    const first = t.start();
    await first.configure({ enabled: true, endpoint: '' });
    await first.stop();
    t.crash('a', {});
    const second = t.start();
    await second.configure({ enabled: true, endpoint: '' });
    expect((await second.status()).queued).toBe(1);
    await second.stop();
    expect(post).not.toHaveBeenCalled();
    const third = t.start({ defaultDsn: dsn });
    await third.configure({ enabled: true, endpoint: '' });
    await vi.waitFor(() => expect(got).toHaveLength(1));
  });

  it('L29 §5.9.2: a dump that cannot be read is passed over, and is not tried again', async () => {
    const t = setup();
    const first = t.start();
    await first.configure({ enabled: true, endpoint: '' });
    await first.stop();
    t.crash('good', {});
    writeFileSync(join(t.crashpad, 'pending', 'bad.dmp'), 'KODA-CANARY');
    utimesSync(join(t.crashpad, 'pending', 'bad.dmp'), NOW / 1_000, NOW / 1_000);
    const second = t.start();
    await second.configure({ enabled: true, endpoint: '' });
    expect((await second.status()).queued).toBe(1);
    expect(t.lines).toEqual(['a crash dump was not readable']);
    expect(readFileSync(join(t.dir, 'state.json'), 'utf8')).toContain('bad.dmp');
  });

  it('L29 §5.9.1: dumps of more than 30 days are deleted with what belongs to them', async () => {
    const t = setup();
    t.crash('old', {}, NOW - 31 * 86_400_000);
    t.crash('new', {}, NOW - 29 * 86_400_000);
    writeFileSync(join(t.crashpad, 'pending', 'old.meta'), 'x');
    mkdirSync(join(t.crashpad, 'attachments', 'old'), { recursive: true });
    mkdirSync(join(t.crashpad, 'reports'));
    expect(await deleteOldDumps(t.crashpad, NOW)).toBe(1);
    expect(readdirSync(join(t.crashpad, 'pending'))).toEqual(['new.dmp']);
    expect(readdirSync(join(t.crashpad, 'attachments'))).toEqual([]);
    expect(await deleteOldDumps(join(t.crashpad, 'nowhere'), NOW)).toBe(0);
  });
});
