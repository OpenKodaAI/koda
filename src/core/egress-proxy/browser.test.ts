import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import { connect, createServer, type AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testKernel } from '../kernel/testing';
import { createBrowserDialer } from './browser-dialer';
import { createBrowserEgress, type BrowserEgressDeps } from './browser';
import { randomToken } from './index';
import { trackOwnPorts } from './own-ports';
import type { BrowserEgress, BrowserListener } from './ports';
import { basic, exchange } from './testing';

const has = (text: string) => (received: Buffer) => received.toString('latin1').includes(text);
const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;

interface Seen {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: string;
}

let site: Server;
let seen: Seen[];
let blocked: { host: string; contextId: string; reason: string }[];
let dialled: string[];
let names: Record<string, string[][]>;
let koda: number[];
let killed: boolean;
let open: BrowserListener[];

/**
 * Names come from `names`: each lookup takes the next answer and keeps the last. A public address
 * is connected to the site on loopback, because no packet of a test leaves the machine.
 */
function deps(over: Partial<BrowserEgressDeps> = {}): BrowserEgressDeps {
  const real = createBrowserDialer();
  return {
    dialer: {
      resolve(host) {
        const answers = names[host];
        if (!answers) return real.resolve(host);
        return Promise.resolve((answers.length > 1 ? answers.shift() : answers[0]) ?? []);
      },
      connect(address, port) {
        dialled.push(`${address}:${port}`);
        return address.startsWith('93.184.')
          ? real.connect('127.0.0.1', portOf(site))
          : real.connect(address, port);
      },
    },
    events: { blocked: (payload) => blocked.push(payload) },
    killEngaged: () => killed,
    ownPorts: () => koda,
    ownAddresses: () => new Set(['172.31.7.9', 'fd12::9']),
    token: randomToken,
    logger: testKernel().logger,
    ...over,
  };
}

async function listener(
  allowPrivate: Parameters<BrowserEgress['openBrowser']>[0]['allowPrivate'] = () => false,
  over: Partial<BrowserEgressDeps> = {},
) {
  const made = await createBrowserEgress(deps(over)).openBrowser({
    contextId: 'ctx',
    allowPrivate,
  });
  open.push(made);
  return made;
}

const sign = (l: BrowserListener) => `Proxy-Authorization: ${basic(l.password, l.username)}\r\n`;
const ask = async (l: BrowserListener, authority: string, auth = sign(l)) =>
  (
    await exchange(
      l.port,
      [`CONNECT ${authority} HTTP/1.1\r\nHost: x\r\n${auth}\r\n`],
      has('\r\n\r\n'),
    )
  ).toString('latin1');
const get = async (l: BrowserListener, url: string) =>
  (
    await exchange(
      l.port,
      [`GET ${url} HTTP/1.1\r\nHost: other.test\r\n${sign(l)}Connection: close\r\n\r\n`],
      () => false,
    )
  ).toString('latin1');

beforeEach(async () => {
  seen = [];
  blocked = [];
  dialled = [];
  names = { 'site.test': [['93.184.1.1']] };
  koda = [];
  killed = false;
  open = [];
  site = createHttpServer((message, answer) => {
    let body = '';
    message.on('data', (chunk: Buffer) => (body += chunk.toString()));
    message.on('end', () => {
      seen.push({ method: message.method, url: message.url, headers: message.headers, body });
      answer.setHeader('set-cookie', ['a=1', 'b=2']);
      answer.end('hello from the site');
    });
  });
  site.on('upgrade', (message, socket) => {
    socket.on('end', () => socket.destroy()).resume();
    const key = message.headers['sec-websocket-key'] ?? '';
    const accept = createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
});
afterEach(async () => {
  for (const l of open) await l.close();
  site.closeAllConnections();
  await new Promise((resolve) => site.close(resolve));
});

describe('the listener of a browser (L09 §5.11, L23 §5.1)', () => {
  it('L09 AC 54: a name that resolves to the metadata address is refused and recorded', async () => {
    names['cloud.test'] = [['169.254.169.254']];
    const l = await listener(() => true);
    const last: string[] = [];
    l.onBlocked(({ host, port }) => last.push(`${host}:${port}`));
    expect(await ask(l, 'cloud.test:80')).toMatch(/^HTTP\/1\.1 403 /);
    expect(await ask(l, 'cloud.test:80')).toMatch(/^HTTP\/1\.1 403 /);
    expect(blocked).toEqual([{ host: 'cloud.test', contextId: 'ctx', reason: 'ssrf' }]);
    expect(last).toEqual(['cloud.test:80', 'cloud.test:80']);
    expect(dialled).toEqual([]);
  });

  it('L09 AC 54: a port of Koda is refused whatever the owner answers', async () => {
    koda = [portOf(site)];
    const l = await listener(() => true);
    for (const host of [
      '127.0.0.1',
      'localhost',
      'localhost.',
      '[::1]',
      '[::ffff:127.0.0.1]',
      '127.1',
    ])
      expect(await ask(l, `${host}:${koda[0]}`), host).toMatch(/^HTTP\/1\.1 403 /);
    expect(await get(l, `http://127.0.0.1:${koda[0]}/`)).toMatch(/^HTTP\/1\.1 403 /);
    expect(dialled).toEqual([]);
    expect(blocked.every((event) => event.reason === 'ssrf')).toBe(true);
  });

  it('L09 AC 54: a detected coding port on loopback passes, another port does not', async () => {
    const port = portOf(site);
    const l = await listener((target) => target.port === port);
    expect(await get(l, `http://localhost:${port}/app`)).toContain('hello from the site');
    expect(await ask(l, `localhost:${port + 1}`)).toMatch(/^HTTP\/1\.1 403 /);
    expect(seen).toHaveLength(1);
  });

  it('L23 AC 29: a lent port is dialled in place of the port that the page named', async () => {
    const port = portOf(site);
    const lent = { port, live: () => true };
    // The forward is a listener of this process, and only the owner knows that it is lent.
    koda = [port];
    const l = await listener(({ port: wanted }) => Promise.resolve(wanted === 3_000 && lent));
    expect(await get(l, 'http://localhost:3000/a')).toContain('hello from the site');
    expect(seen[0]?.headers.host).toBe('localhost:3000');
    expect(await ask(l, '127.0.0.1:3000')).toMatch(/^HTTP\/1\.1 200 /);
    expect(new Set(dialled)).toEqual(new Set([`127.0.0.1:${port}`]));
    // Every other port of the page is judged for itself.
    expect(await ask(l, '127.0.0.1:3001')).toMatch(/^HTTP\/1\.1 403 /);
    expect(await ask(l, `127.0.0.1:${port}`)).toMatch(/^HTTP\/1\.1 403 /);
  });

  it('L23 AC 29: a loan that ended, or a name that also means another address, is refused', async () => {
    let live = false;
    const l = await listener(() => ({ port: portOf(site), live: () => live }));
    expect(await ask(l, 'localhost:3000')).toMatch(/^HTTP\/1\.1 403 /);
    live = true;
    names['both.test'] = [['127.0.0.1', '93.184.1.1']];
    expect(await ask(l, 'both.test:3000')).toMatch(/^HTTP\/1\.1 403 /);
    names['meta.test'] = [['127.0.0.1', '169.254.169.254']];
    expect(await ask(l, 'meta.test:3000')).toMatch(/^HTTP\/1\.1 403 /);
    expect(dialled).toEqual([]);
  });

  it('L09 AC 54: a WebSocket upgrade to an allowed host passes', async () => {
    const l = await listener();
    const received = await exchange(
      l.port,
      [
        `CONNECT site.test:80 HTTP/1.1\r\nHost: site.test:80\r\n${sign(l)}\r\n`,
        'GET /ws HTTP/1.1\r\nHost: site.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
          'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
      ],
      has('Sec-WebSocket-Accept'),
    );
    expect(received.toString('latin1')).toContain('101 Switching Protocols');
    expect(received.toString('latin1')).toContain('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
    expect(blocked).toEqual([]);
  });

  it('a name that changes its answer reaches only the address that was judged', async () => {
    names['rebind.test'] = [['93.184.1.1'], ['127.0.0.1']];
    const l = await listener();
    expect(await get(l, 'http://rebind.test/')).toContain('hello from the site');
    expect(dialled).toEqual(['93.184.1.1:80']);
    expect(await get(l, 'http://rebind.test/')).toMatch(/^HTTP\/1\.1 403 /);
    expect(dialled).toEqual(['93.184.1.1:80']);
  });

  it.each([
    ['one private answer among public ones', ['93.184.1.1', '10.0.0.5']],
    ['an address of this computer', ['172.31.7.9']],
    ['an IPv6 address of this computer', ['fd12:0::9']],
    ['a mapped loopback address', ['::ffff:7f00:1']],
    ['a private address', ['192.168.1.1']],
    ['the shared range of carriers', ['100.64.0.1']],
    ['loopback of IPv6', ['::1']],
  ])('%s needs the permission of the owner', async (_title, answer) => {
    names['lan.test'] = [answer];
    const asked: string[] = [];
    const l = await listener(({ host, address }) => {
      asked.push(`${host} ${address}`);
      return false;
    });
    expect(await ask(l, 'lan.test:80')).toMatch(/^HTTP\/1\.1 403 /);
    expect(asked).toHaveLength(1);
    expect(dialled).toEqual([]);
  });

  it.each([
    '0.0.0.0',
    '0',
    '[::]',
    '[fe80::1]',
    '169.254.1.1',
    '[::ffff:169.254.169.254]',
    '[64:ff9b::a9fe:a9fe]',
  ])('%s is refused whatever the owner allows', async (host) => {
    const l = await listener(() => true);
    expect(await ask(l, `${host}:80`)).toMatch(/^HTTP\/1\.1 403 /);
    expect(dialled).toEqual([]);
  });

  it('another process gets nothing without the name and the password', async () => {
    const l = await listener();
    const other = await listener();
    for (const auth of ['', `Proxy-Authorization: ${basic('guess')}\r\n`, sign(other)]) {
      const answer = await ask(l, 'site.test:80', auth);
      expect(answer).toMatch(/^HTTP\/1\.1 407 /);
      expect(answer.toLowerCase()).toContain('proxy-authenticate: basic');
    }
    const plain = await exchange(
      l.port,
      ['GET http://site.test/ HTTP/1.1\r\nHost: site.test\r\n\r\n'],
      () => false,
    );
    expect(plain.toString()).toMatch(/^HTTP\/1\.1 407 /);
    expect(dialled).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('the site never sees the password, also in a second request on one connection', async () => {
    const l = await listener();
    const head = (path: string) =>
      `POST http://site.test${path} HTTP/1.1\r\nHost: front.test\r\n${sign(l)}` +
      'Proxy-Connection: keep-alive\r\nConnection: x-private\r\nX-Private: 1\r\nX-Kept: yes\r\n' +
      'Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n';
    const received = await exchange(l.port, [head('/1') + head('/2?q=1')], (all) =>
      /hello[^]*hello/.test(all.toString('latin1')),
    );
    expect(received.toString('latin1').match(/set-cookie: [ab]=/gi)).toHaveLength(4);
    expect(seen.map(({ method, url, body }) => [method, url, body])).toEqual([
      ['POST', '/1', 'abc'],
      ['POST', '/2?q=1', 'abc'],
    ]);
    for (const { headers } of seen) {
      expect(headers.host).toBe('site.test');
      expect(headers['x-kept']).toBe('yes');
      expect(headers).not.toHaveProperty('x-private');
      expect(JSON.stringify(headers)).not.toContain(l.password);
      expect(JSON.stringify(headers)).not.toMatch(/proxy/i);
    }
  });

  it('refuses everything while the kill switch is on', async () => {
    killed = true;
    const l = await listener(() => true);
    expect(await ask(l, 'site.test:80')).toMatch(/^HTTP\/1\.1 403 /);
    expect(blocked).toEqual([{ host: 'site.test', contextId: 'ctx', reason: 'killed' }]);
  });

  it('stores at most 200 refused names of one page', async () => {
    const l = await listener();
    const lots = Array.from({ length: 230 }, (_, i) => `n${i}.test`);
    for (const host of lots) names[host] = [['10.0.0.1']];
    let told = 0;
    l.onBlocked(() => (told += 1));
    for (const host of lots) await ask(l, `${host}:80`);
    expect(blocked).toHaveLength(200);
    expect(told).toBe(230);
  });

  it('answers 502 for a name without an address and 400 for another scheme', async () => {
    names['gone.test'] = [[]];
    const l = await listener();
    expect(await ask(l, 'gone.test:80')).toMatch(/^HTTP\/1\.1 502 /);
    expect(await get(l, 'ftp://site.test/')).toMatch(/^HTTP\/1\.1 400 /);
    expect(blocked).toEqual([]);
  });

  it('closing it ends the open tunnels', async () => {
    const l = await listener();
    const socket = connect({ host: '127.0.0.1', port: l.port });
    socket.write(`CONNECT site.test:80 HTTP/1.1\r\nHost: x\r\n${sign(l)}\r\n`);
    await new Promise((resolve) => socket.once('data', resolve));
    const gone = new Promise((resolve) => socket.once('close', resolve));
    socket.on('error', () => undefined);
    await l.close();
    await gone;
  });
});

describe('trackOwnPorts', () => {
  it('knows each port this process listens on until it closes', async () => {
    const ports = trackOwnPorts();
    const l = await listener();
    const raw = createServer();
    await new Promise<void>((resolve) => raw.listen(0, '127.0.0.1', resolve));
    const port = portOf(raw);
    expect(ports.list()).toEqual(expect.arrayContaining([l.port, port]));
    await new Promise((resolve) => raw.close(resolve));
    expect(ports.list()).not.toContain(port);
    ports.stop();
    expect(ports.list()).toEqual([]);
  });
});

it('R5224: the proof is answered once, to the browser of this listener alone, and never dialled', async () => {
  const mine = await listener();
  const { url, answer, asked } = mine.proof();
  const host = new URL(url).host;
  expect(url).not.toContain(answer);
  const get = async (auth: string) =>
    (
      await exchange(
        mine.port,
        [`GET ${url} HTTP/1.1\r\nHost: ${host}\r\n${auth}\r\n`],
        () => false,
      )
    ).toString('latin1');
  expect(await get('')).toMatch(/^HTTP\/1\.1 407/);
  expect(asked()).toBe(false);
  names[host] = [[]];
  expect(await get(sign(mine))).toContain(answer);
  expect(asked()).toBe(true);
  expect(await get(sign(mine))).toMatch(/^HTTP\/1\.1 502/);
  expect(dialled).toEqual([]);
});
