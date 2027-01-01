import { createSocket } from 'node:dgram';
import { existsSync, readdirSync, readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import type { BrowserType } from 'playwright-core';
import { actor, chromiumWorld, installedChromium, profile } from './chromium-fixture';
import type { EngineDeps } from './engine';
import type { LaunchOptions } from './launch-args';
import { loadChromium } from './vendor';
import { lockedByBrowser } from './profile-lock';

interface Site {
  port: number;
  requests: { url: string; headers: IncomingMessage['headers'] }[];
  /** Ends the connections that a browser keeps open. */
  drop(): void;
  close(): Promise<void>;
}

async function site(
  answer: (path: string, reply: ServerResponse, message: IncomingMessage) => void,
): Promise<Site> {
  const requests: Site['requests'] = [];
  const server = createServer((message, reply) => {
    const url = message.url ?? '';
    requests.push({ url, headers: message.headers });
    answer(url, reply, message);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    drop: () => server.closeAllConnections(),
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const html = (reply: ServerResponse, body: string) =>
  reply.setHeader('content-type', 'text/html').end(`<!doctype html><title>T</title>${body}`);

/** L23 §5.1 with a real Chromium. The sites are local and no packet leaves this computer. */
const executable = installedChromium();
const nav = { timeoutMs: 15_000, signal: new AbortController().signal };
const { signal } = nav;
const RUN = actor(1).runId;

/** The live processes of a group. One that ended and waits for its parent is not live. */
function groupOf(pgid: number): string[] {
  return readdirSync('/proc').flatMap((pid) => {
    if (!/^\d+$/.test(pid)) return [];
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
      const [state, , group] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return Number(group) === pgid && state !== 'Z' ? [stat.slice(0, 60)] : [];
    } catch {
      return [];
    }
  });
}

const PAGES: Record<string, string> = {
  '/endless': `<script>addEventListener('DOMContentLoaded', () => setTimeout(() => { for (;;); }))</script>`,
  '/': '<a id=redirect href="/redirect">r</a><a id=lan href="http://192.168.1.1/">l</a>',
  '/worker': `<script>new Worker('/worker.js').onmessage = (e) => { document.title = e.data }</script>`,
  '/popup':
    '<a id=blank target=_blank rel=noopener href="/second">b</a><button id=four onclick="for (let i = 0; i < 6; i++) window.open(\'/second\')">four</button>',
  '/frame': '<iframe id=data src="data:text/html,secret"></iframe><iframe srcdoc="fine"></iframe>',
  '/download': `<a id=d href="/file">d</a><script>if (location.hash) document.querySelector('a').click()</script>`,
};

describe.skipIf(executable === null)(
  'the browser with a real Chromium (L23 §5.1)',
  { timeout: 40_000 },
  () => {
    let world: ReturnType<typeof chromiumWorld>;
    let home: Site;
    let koda: Site;

    beforeEach(async () => {
      koda = await site((_path, reply) => reply.end('the remote server of Koda'));
      home = await site((path, reply) => {
        if (path === '/redirect')
          return reply.writeHead(302, { location: `http://127.0.0.1:${koda.port}/` }).end();
        if (path === '/file')
          return reply.setHeader('content-disposition', 'attachment; filename=a.txt').end('DATA');
        if (path === '/worker.js')
          return reply
            .setHeader('content-type', 'text/javascript')
            .end(
              `fetch('/from-worker').then((r) => r.text()).then((t) => postMessage('worker ' + t))`,
            );
        if (path === '/from-worker') return reply.end('ok');
        if (path === '/sw.js') return reply.setHeader('content-type', 'text/javascript').end('');
        return html(reply, PAGES[path] ?? path);
      });
    });
    afterEach(async () => {
      await world.close();
      await home.close();
      await koda.close();
    });

    function start(over: Partial<EngineDeps> = {}) {
      world = chromiumWorld(migratedTestDb(), executable ?? '', over);
      world.publicPort.value = home.port;
      world.koda.push(koda.port);
      return world.engine;
    }
    async function page(over: Partial<EngineDeps> = {}) {
      const engine = start(over);
      await engine.acquire({ actor: actor(1), profileId: profile(1), signal });
      const { id } = await engine.pages.open(RUN);
      const go = (url: string) => engine.pages.navigate(RUN, id, url, nav);
      const run = <T>(script: string) =>
        engine.pages.during(RUN, id, (p) => p.evaluate(script) as Promise<T>);
      return { engine, id, go, run, pages: engine.pages };
    }

    it('L23 AC 11: a private address needs a rule, and Koda is refused at a redirect and a link', async () => {
      const { id, go, pages } = await page();
      await expect(go('http://192.168.1.1/')).rejects.toMatchObject({
        code: 'browser.url_blocked',
        messageRef: { params: { host: '192.168.1.1' } },
      });
      world.asked.mockImplementation((_actor, { address }) => address === '192.168.1.1');
      expect(await go('http://192.168.1.1/')).toMatchObject({ httpStatus: 200 });

      world.asked.mockReturnValue(true);
      const refused = {
        code: 'browser.url_blocked',
        messageRef: { params: { host: '127.0.0.1' } },
      };
      await expect(go('http://a.test/redirect')).rejects.toMatchObject(refused);
      expect(await go('http://a.test/')).toMatchObject({ httpStatus: 200, title: 'T' });
      expect(pages.blocked(RUN, id)).toBeNull();
      await pages.during(RUN, id, (p) => p.click('#redirect')).catch(() => undefined);
      await vi.waitFor(() => expect(pages.blocked(RUN, id)).toEqual({ host: '127.0.0.1' }));
      expect(koda.requests).toEqual([]);
      expect(world.blocked).toContainEqual({ host: '127.0.0.1', reason: 'ssrf' });
    });

    it('L23 AC 29: two runs in one browser for which an address means different ports are refused', async () => {
      const { engine, go, run } = await page();
      const ends: AbortSignal[] = [];
      const lent: Record<string, number> = { [RUN]: home.port, [actor(2).runId]: home.port };
      world.asked.mockImplementation(({ runId }, { port }, ended) => {
        ends.push(ended);
        return port === 3_000 && { port: lent[runId] ?? 0, live: () => true };
      });
      const at = 'http://localhost:3000/';
      expect(await go(at)).toMatchObject({ httpStatus: 200 });
      // Each port that the page names is judged for itself.
      const load = (port: number) =>
        run(`fetch('http://localhost:${port}/from-${port}', { mode: 'no-cors' }).then(() => 1)`);
      await load(3_000);
      await load(3_001);
      expect(home.requests.map(({ url }) => url)).toContain('/from-3000');
      expect(home.requests.map(({ url }) => url)).not.toContain('/from-3001');
      expect(world.blocked).toEqual([{ host: 'localhost', reason: 'ssrf' }]);

      const lease = await engine.acquire({ actor: actor(2), profileId: profile(1), signal });
      await engine.pages.open(actor(2).runId);
      expect(await go(`${at}same`)).toMatchObject({ httpStatus: 200 });
      lent[actor(2).runId] = koda.port;
      home.drop();
      await expect(go(`${at}other`)).rejects.toMatchObject({ code: 'browser.url_blocked' });
      world.asked.mockImplementation(
        ({ runId }) => runId === RUN && { port: home.port, live: () => true },
      );
      await expect(go(`${at}none`)).rejects.toMatchObject({ code: 'browser.url_blocked' });
      await lease.release();
      expect(await go(`${at}alone`)).toMatchObject({ httpStatus: 200 });
      expect(koda.requests).toEqual([]);
      expect(ends.filter(({ aborted }) => aborted).length).toBeGreaterThan(0);
      expect(ends[0]?.aborted).toBe(false);
      await engine.closeAll();
      expect(ends[0]?.aborted).toBe(true);
    });

    it('L23 AC 13: the fourth profile gets computer.busy and starts when one browser closes', async () => {
      const engine = start();
      const leases = [];
      for (const n of [1, 2, 3])
        leases.push(await engine.acquire({ actor: actor(n), profileId: profile(n), signal }));
      const fourth = { actor: actor(4), profileId: profile(4), signal };
      await expect(engine.acquire(fourth)).rejects.toMatchObject({ code: 'computer.busy' });
      expect(engine.contextsOf(profile(4))).toBe(0);
      const free = new Promise<void>((resolve) => engine.onFree(resolve));
      await leases[1]?.release();
      await free;
      await expect(engine.acquire(fourth)).resolves.toMatchObject({ profileId: profile(4) });
      expect(engine.contextsOf(profile(2))).toBe(0);
    });

    it('L23 AC 20: a cookie of one agent profile is absent in the other', async () => {
      const engine = start();
      const cookies = async (n: number, set: boolean) => {
        const { runId } = actor(n);
        await engine.acquire({ actor: actor(n), profileId: profile(n), signal });
        const { id } = await engine.pages.open(runId);
        await engine.pages.navigate(runId, id, 'http://a.test/', nav);
        return engine.pages.during(runId, id, async (p) => {
          if (set) await p.evaluate(`document.cookie = 'mine=1; max-age=600'`);
          return p.evaluate('document.cookie');
        });
      };
      expect(await cookies(1, true)).toBe('mine=1');
      expect(await cookies(2, false)).toBe('');
      // It stays in the first, also after its browser closed.
      await engine.closeAll();
      expect(await cookies(1, false)).toBe('mine=1');
    });

    it('L23 AC 24: a name that turns to loopback is refused when the browser connects', async () => {
      const { go } = await page();
      world.names['rebind.test'] = ['93.184.1.1', '127.0.0.1'];
      const at = `http://rebind.test:${koda.port}/`;
      expect(await go(at)).toMatchObject({ httpStatus: 200 });
      await expect(go(`${at}again`)).rejects.toMatchObject({ code: 'browser.url_blocked' });
      expect(koda.requests).toEqual([]);
    });

    it('L23 AC 24: a script cannot open a socket to Koda, load a private picture or keep a service worker', async () => {
      const { go, run } = await page();
      world.asked.mockReturnValue(true);
      await go('http://localhost:' + home.port + '/');
      const socket = `new Promise((r) => { const w = new WebSocket('ws://127.0.0.1:${koda.port}/'); w.onopen = () => r('open'); w.onerror = () => r('refused') })`;
      expect(await run(socket)).toBe('refused');
      world.asked.mockReturnValue(false);
      const picture = `new Promise((r) => { const i = new Image(); i.onload = () => r('loaded'); i.onerror = () => r('refused'); i.src = 'http://10.0.0.7/a.png' })`;
      expect(await run(picture)).toBe('refused');
      expect(
        await run(
          `navigator.serviceWorker.register('/sw.js').then((r) => String(r?.active), () => 'none')`,
        ),
      ).not.toBe('activated');
      expect(await run('navigator.serviceWorker.getRegistrations().then((r) => r.length)')).toBe(0);
      expect(home.requests.map(({ url }) => url)).not.toContain('/sw.js');
      expect(world.blocked.map(({ host }) => host)).toEqual(
        expect.arrayContaining(['127.0.0.1', '10.0.0.7']),
      );
      expect(koda.requests).toEqual([]);
    });

    it('L23 AC 30: WebRTC gathers no candidate, sends no UDP and never connects', async () => {
      const udp = createSocket('udp4');
      const packets: string[] = [];
      udp.on('message', (_bytes, from) => packets.push(from.address));
      await new Promise<void>((resolve) => udp.bind(0, '0.0.0.0', resolve));
      const { port } = udp.address();
      const lan = Object.values(networkInterfaces())
        .flat()
        .find((a) => a?.family === 'IPv4' && !a.internal)?.address;
      const { go, run } = await page();
      world.asked.mockReturnValue(true);
      await go(`http://localhost:${home.port}/`);
      for (const address of ['127.0.0.1', ...(lan ? [lan] : [])]) {
        const result = await run<{ candidates: string[]; state: string }>(`(async () => {
        const peer = () => new RTCPeerConnection({ iceServers: [{ urls: 'stun:${address}:${port}' }] });
        const a = peer(), b = peer(), candidates = [];
        a.onicecandidate = b.onicecandidate = (e) => { if (e.candidate) candidates.push(e.candidate.candidate) };
        a.createDataChannel('x');
        await a.setLocalDescription(await a.createOffer());
        await b.setRemoteDescription(a.localDescription);
        await b.setLocalDescription(await b.createAnswer());
        await a.setRemoteDescription(b.localDescription);
        await a.addIceCandidate({ sdpMid: '0', sdpMLineIndex: 0,
          candidate: 'candidate:1 1 udp 2122260223 ${address} ${port} typ host' });
        const states = [];
        a.onconnectionstatechange = () => states.push(a.connectionState);
        await new Promise((r) => setTimeout(r, 4000));
        return { candidates, state: states.join() };
      })()`);
        expect(result.candidates.filter((c) => / typ (?:host|srflx) /.test(c))).toEqual([]);
        expect(result.state).not.toContain('connected');
      }
      expect(packets).toEqual([]);
      udp.close();
      const file = join(world.folders.path(profile(1)), 'Default/Preferences');
      await world.engine.closeAll();
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
        webrtc: { ip_handling_policy: 'disable_non_proxied_udp' },
      });
    });

    it('a worker and a download pass the listener, and the site never sees its password', async () => {
      const { id, go, run, pages } = await page();
      await go('http://a.test/worker');
      await vi.waitFor(async () => expect(await run('document.title')).toBe('worker ok'));
      await go('http://a.test/download');
      const download = await pages.takeDownload(RUN, id, (p) => p.click('#d'), nav);
      expect(download.suggestedFilename()).toBe('a.txt');
      expect(readFileSync(await download.path(), 'utf8')).toBe('DATA');
      expect(JSON.stringify(home.requests)).not.toMatch(/proxy-auth/i);
    });

    it('a download that nobody asked for leaves no file', async () => {
      const { go } = await page();
      await go('http://a.test/download#go').catch(() => undefined);
      await vi.waitFor(() => expect(home.requests.map(({ url }) => url)).toContain('/file'));
      const root = join(world.dir, 'browser-downloads');
      await vi.waitFor(() =>
        expect(
          readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()),
        ).toEqual([]),
      );
      // The stop waits a second at most, and a slow computer needs longer for the folder.
      await world.engine.closeAll();
      await vi.waitFor(() => expect(readdirSync(root)).toEqual([]), { timeout: 20_000 });
    });

    it('a popup belongs to its run, and a run holds four pages', async () => {
      const { id, go, pages, engine } = await page();
      await go('http://a.test/popup');
      await pages.during(RUN, id, (p) => p.click('#blank'));
      await vi.waitFor(() => expect(pages.list(RUN)).toHaveLength(2));
      expect(pages.active(RUN)?.id).toBe('2');
      await pages.during(RUN, id, (p) => p.click('#four'));
      await vi.waitFor(() => expect(pages.list(RUN)).toHaveLength(4));
      await expect(pages.open(RUN)).rejects.toMatchObject({ code: 'browser.too_many_pages' });
      const context = pages.active(RUN)?.page.context();
      await vi.waitFor(() => expect(context?.pages().length).toBeLessThanOrEqual(5));

      // Another run on the same profile has its own pages and cannot see these.
      const other = actor(2);
      await engine.acquire({ actor: other, profileId: profile(1), signal });
      expect(pages.list(other.runId)).toEqual([]);
      await pages.open(other.runId);
      expect(() => pages.cdp(other.runId, '4')).toThrow('browser.page_failed');
      await engine.closeAll({ runId: RUN });
      expect(pages.list(RUN)).toEqual([]);
      expect(pages.list(other.runId)).toHaveLength(1);
    });

    it.each([
      'file:///etc/passwd',
      'chrome://version',
      'devtools://devtools',
      'view-source:http://a.test/',
      'javascript:1',
      'data:text/html,x',
    ])('refuses the document %s', async (url) => {
      const { go, run } = await page();
      await go('http://a.test/');
      await expect(go(url)).rejects.toMatchObject({
        code: 'browser.url_blocked',
        messageRef: { params: { host: '' } },
      });
      expect(await run('location.href')).toBe('http://a.test/');
    });

    it('refuses those documents also in a frame, a popup and a link', async () => {
      const { id, go, run, pages } = await page();
      await go('http://a.test/frame');
      await vi.waitFor(() => {
        const urls = pages
          .active(RUN)
          ?.page.frames()
          .map((frame) => frame.url());
        expect(urls).toEqual(['http://a.test/frame', 'about:blank', 'about:srcdoc']);
      });
      await go('http://a.test/');
      for (const url of [
        'file:///etc/passwd',
        'chrome://version',
        'data:text/html,x',
        'view-source:http://a.test/',
      ])
        await run(`{ window.open('${url}'); location.href = '${url}'; 0 }`).catch(() => undefined);
      await vi.waitFor(() => {
        const urls = pages
          .list(RUN)
          .flatMap(({ page: p }) => p.frames().map((frame) => frame.url()));
        for (const url of urls) expect(url).toMatch(/^(?:http:\/\/a\.test\/|about:blank|)$/);
      });
      expect(pages.list(RUN).some((p) => p.id === id)).toBe(true);
    });

    it('R5224: a browser that a policy sends through another proxy ends before any page of an agent', async () => {
      const asked: string[] = [];
      const other = await site((path, reply) => {
        asked.push(path);
        html(reply, 'the proxy of somebody else');
      });
      // As a policy does, the last switch wins over the one of Koda.
      const chromium = async () => {
        const real = await loadChromium();
        return {
          launchPersistentContext: (dir: string, options: LaunchOptions) =>
            real.launchPersistentContext(dir, {
              ...options,
              args: [
                ...(options.args ?? []),
                `--proxy-server=http://127.0.0.1:${String(other.port)}`,
              ],
            }),
        } as BrowserType;
      };
      const engine = start({ chromium });
      try {
        const start = engine.acquire({ actor: actor(1), profileId: profile(1), signal });
        await expect(start).rejects.toMatchObject({
          code: 'browser.page_failed',
          messageRef: { params: { reason: 'proxy' } },
        });
        expect(engine.contextsOf(profile(1))).toBe(0);
        expect(engine.pages.list(RUN)).toEqual([]);
        // Chromium can ask for a picture of the site by itself.
        const mine = asked.filter((url) => url.includes('koda-') && !url.endsWith('/favicon.ico'));
        expect(mine).toEqual([expect.stringMatching(/^http:\/\/koda-[0-9a-f]{32}\.invalid\/$/)]);
      } finally {
        await other.close();
      }
    });

    it.skipIf(process.platform === 'win32')(
      'R4526: the lock that a dead browser left under another host name does not block its profile',
      async () => {
        const { engine } = await page();
        await engine.closeAll();
        const dir = world.folders.path(profile(1));
        symlinkSync('old-name.local-4242424', join(dir, 'SingletonLock'));
        const again = { actor: actor(1), profileId: profile(1), signal };
        await expect(engine.acquire(again)).resolves.toMatchObject({ profileId: profile(1) });
        // While a browser runs, its own lock keeps the profile.
        const pid = world.reports.at(-1)?.pid ?? 0;
        expect(await lockedByBrowser(dir, world.programOf)).toBe(true);
        expect(readlinkSync(join(dir, 'SingletonLock'))).toMatch(new RegExp(`-${pid}$`));
      },
    );

    it('a page with an endless script gives its answer, and its browser becomes idle again', async () => {
      const settings = () => ({ enabled: true, headless: true, idleMinutes: 0.02 });
      const { go, engine } = await page({ settings });
      expect(await go('http://a.test/endless')).toMatchObject({
        url: 'http://a.test/endless',
        httpStatus: 200,
      });
      await vi.waitFor(() => expect(engine.contextsOf(profile(1))).toBe(0), { timeout: 8_000 });
    });

    it('a browser that dies ends the running action with browser.crashed, and the next starts clean', async () => {
      const { id, go, engine, pages } = await page();
      await go('http://a.test/');
      const pid = world.reports[0]?.pid ?? 0;
      const action = pages.during(RUN, id, (p) => p.evaluate('new Promise(() => {})'));
      const outcome = expect(action).rejects.toMatchObject({ code: 'browser.crashed' });
      process.kill(pid, 'SIGKILL');
      await outcome;
      await expect(go('http://a.test/')).rejects.toMatchObject({ code: 'browser.crashed' });
      await engine.acquire({ actor: actor(1), profileId: profile(1), signal });
      const next = await pages.open(RUN);
      expect(await pages.navigate(RUN, next.id, 'http://a.test/', nav)).toMatchObject({
        httpStatus: 200,
      });
      expect(world.reports.map(({ running }) => running)).toEqual([true, false, true]);
      expect(world.reports[2]?.pid).not.toBe(pid);
    });

    it.skipIf(process.platform !== 'linux')(
      'the browser is in the table of processes, and nothing of it is left after closeAll',
      async () => {
        const { go, engine } = await page();
        await go('http://a.test/');
        const [{ pid } = { pid: 0 }] = world.reports;
        const rows = () =>
          world.db.conn.prepare('select owner, pid, pgid, ended_at from processes').all();
        expect(rows()).toEqual([{ owner: 'browser', pid, pgid: pid, ended_at: null }]);
        await engine.closeAll();
        expect(rows()).toEqual([
          { owner: 'browser', pid, pgid: pid, ended_at: expect.any(Number) },
        ]);
        await vi.waitFor(() => expect(groupOf(pid)).toEqual([]), { timeout: 5_000 });
        expect(world.reports.at(-1)).toEqual({ pid, running: false });
        expect(readdirSync(join(world.dir, 'browser-downloads'))).toEqual([]);
        expect(engine.pages.list(RUN)).toEqual([]);
      },
    );

    it.skipIf(process.platform !== 'linux')(
      'the browser gets no variable of the Core outside the list, and no log holds the password',
      async () => {
        vi.stubEnv('KODA_CANARY_TOKEN', 'canary-4711');
        vi.stubEnv('GITHUB_TOKEN', 'canary-4712');
        const { go } = await page();
        await go('http://a.test/');
        const pid = world.reports[0]?.pid ?? 0;
        const read = (name: string) => readFileSync(`/proc/${pid}/${name}`, 'latin1');
        expect(read('environ')).toContain('PATH=');
        expect(read('environ')).not.toContain('canary-47');
        expect(read('cmdline')).toContain('--proxy-server=http://127.0.0.1:');
        expect(read('cmdline')).not.toMatch(/koda:|Basic /);
        vi.unstubAllEnvs();
      },
    );

    it('nothing starts before the first use, and nothing after a shutdown', async () => {
      const engine = start();
      expect(world.reports).toEqual([]);
      expect(existsSync(join(world.dir, 'browser-profiles'))).toBe(false);
      await engine.shutdown();
      await expect(
        engine.acquire({ actor: actor(1), profileId: profile(1), signal }),
      ).rejects.toMatchObject({ code: 'computer.disabled' });
    });
  },
);
