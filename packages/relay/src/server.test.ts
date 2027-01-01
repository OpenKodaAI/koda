import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { request, type IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { systemClock } from './clock';
import { createLog, type Log } from './log';
import { RELAY_CLOSE, RELAY_LIMITS, decodeStream, encodeStream } from './protocol';
import { startRelay, type Relay } from './server';
import { loadShell } from './shell';
import { KEY, ROOM } from './testing';

const TOKEN = 't'.repeat(43);
const HOOK = `/w/${ROOM}/hooks/${TOKEN}`;
const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
let folder: string;
let relay: Relay;
let lines: string[];
let log: Log;

const open = new Set<WebSocket>();

function writeShell(files: Record<string, string>, list = files) {
  mkdirSync(join(folder, 'assets'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const hashes = Object.fromEntries(Object.entries(list).map(([name, text]) => [name, sha(text)]));
  writeFileSync(join(folder, 'shell.json'), JSON.stringify({ files: hashes }));
}
const FILES = { 'index.html': '<!doctype html>', 'assets/app-1.js': 'let a', 'sw.js': 'let b' };

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'koda-relay-'));
  writeShell(FILES);
  writeFileSync(join(folder, 'extra.txt'), 'not in the list');
  lines = [];
  log = createLog(systemClock, (line) => lines.push(line));
  relay = await startRelay({
    host: '127.0.0.1',
    port: 0,
    rooms: [ROOM],
    shell: loadShell(folder),
    clock: systemClock,
    log,
  });
});
afterEach(async () => {
  for (const ws of open) ws.terminate();
  open.clear();
  await relay.close();
  rmSync(folder, { recursive: true });
});

function http(method: string, path: string, body?: Buffer, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
    (resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: relay.port, method, path, headers, agent: false },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (part: string) => (text += part));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
          );
        },
      );
      req.on('error', reject);
      req.end(body);
    },
  );
}
/** A socket with everything that it got. */
function socket(path: string, origin?: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${relay.port.toString()}${path}`, {
    ...(origin === undefined ? {} : { origin }),
  });
  open.add(ws);
  const got: (string | Buffer)[] = [];
  const state = { status: 0, code: 0 };
  ws.on('message', (data: Buffer, binary) => got.push(binary ? data : data.toString()));
  ws.on('error', () => undefined);
  ws.on('unexpected-response', (req, res) => {
    state.status = res.statusCode ?? 0;
    req.destroy();
  });
  ws.on('close', (code) => (state.code = code));
  return { ws, got, state };
}
const origin = () => `https://127.0.0.1:${relay.port.toString()}`;
const phone = (path = `/r/${ROOM}/rpc`) => socket(path, origin());
async function core(more: Record<string, unknown> = {}) {
  const one = socket('/v1/core');
  one.ws.once('open', () =>
    one.ws.send(JSON.stringify({ type: 'attach', v: 1, roomKey: KEY, ...more })),
  );
  await expect.poll(() => one.got.length).toBe(1);
  return one;
}

describe('the app of the phone', () => {
  it('L24 AC 28: serves its own files, with the headers of the Core, and nothing else', async () => {
    const start = await http('GET', `/r/${ROOM}/`);
    expect(start).toMatchObject({ status: 200, body: FILES['index.html'] });
    expect(start.headers).toMatchObject({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-type': 'text/html; charset=utf-8',
    });
    expect(String(start.headers['content-security-policy'])).toContain("script-src 'self'");
    expect((await http('GET', `/r/${ROOM}/pair`)).body).toBe(FILES['index.html']);
    const app = await http('GET', `/r/${ROOM}/assets/app-1.js`);
    expect(app.body).toBe(FILES['assets/app-1.js']);
    expect(app.headers['cache-control']).toContain('immutable');
    expect(await http('HEAD', `/r/${ROOM}/sw.js`)).toMatchObject({ status: 200, body: '' });
    for (const path of ['extra.txt', 'shell.json', '../shell.json', '%2e%2e/shell.json', 'assets/'])
      expect((await http('GET', `/r/${ROOM}/${path}`)).status, path).toBe(404);
    expect((await http('GET', `/r/${'b'.repeat(43)}/`)).status).toBe(403);
  });

  it('does not start with a file that is not the one of its release', () => {
    writeShell(FILES, { ...FILES, 'sw.js': 'other' });
    expect(() => loadShell(folder)).toThrow('sw.js');
    writeShell({ 'sw.js': '' });
    expect(() => loadShell(folder)).toThrow('start page');
    writeFileSync(join(folder, 'shell.json'), JSON.stringify({ files: { '../x': sha('') } }));
    expect(() => loadShell(folder)).toThrow('list');
  });
});

it('L24 AC 3: no answer of any route lets another origin read it', async () => {
  const other = 'b'.repeat(43);
  const paths = [
    ...['/', '/v1/core', '/nothing', '/r/', `/r/${ROOM}`, `/r/${ROOM}/rpc`, `/r/${ROOM}/none`],
    ...[...Object.keys(FILES), '', 'pair'].map((name) => `/r/${ROOM}/${name}`),
    ...[`/r/${other}/`, HOOK, `${HOOK}?a=1`, `/w/${other}/hooks/${TOKEN}`],
  ];
  const seen = new Set<number>();
  const crawl = async () => {
    for (const path of paths)
      for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS', 'PUT', 'DELETE'])
        for (const from of [origin(), 'https://evil.test', 'null']) {
          const { status, headers } = await http(method, path, undefined, {
            Origin: from,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Private-Network': 'true',
          });
          seen.add(status);
          const names = Object.keys(headers).filter((name) => name.startsWith('access-control'));
          expect(names, `${method} ${path}`).toEqual([]);
          if (method === 'OPTIONS') expect(status, path).not.toBe(200);
        }
  };
  await crawl();
  await core();
  await crawl();
  expect([...seen].sort()).toEqual(expect.arrayContaining([200, 403, 404, 405, 503]));
  const upgrade = phone();
  const [answer] = (await once(upgrade.ws, 'upgrade')) as [IncomingMessage];
  expect(Object.keys(answer.headers).filter((name) => name.startsWith('access-'))).toEqual([]);
});

describe('sockets', () => {
  it('L24 AC 23: carries frames between a device and its Core, and no attacker is the Core', async () => {
    const early = phone();
    await expect.poll(() => early.state.status).toBe(503);
    const desktop = await core();
    const device = phone();
    await expect.poll(() => desktop.got.length).toBe(2);
    device.ws.send(Buffer.from('to the desktop'));
    await expect.poll(() => desktop.got.length).toBe(3);
    const frame = decodeStream(desktop.got[2] as Buffer);
    expect(Buffer.from(frame?.payload ?? []).toString()).toBe('to the desktop');
    desktop.ws.send(
      encodeStream({ kind: 'data', streamId: 1, payload: Buffer.from('to the phone') }),
    );
    await expect.poll(() => device.got.map(String)).toEqual(['to the phone']);

    const thief = socket('/v1/core');
    thief.ws.once('open', () =>
      thief.ws.send(JSON.stringify({ type: 'attach', v: 1, roomKey: ROOM })),
    );
    await expect.poll(() => thief.state.code).toBe(RELAY_CLOSE.room);
    expect(desktop.ws.readyState).toBe(WebSocket.OPEN);
    expect(device.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('refuses another origin and another room before there is a socket', async () => {
    await core();
    const foreign = socket(`/r/${ROOM}/rpc`, 'https://evil.test');
    const other = phone(`/r/${'b'.repeat(43)}/rpc`);
    await expect.poll(() => [foreign.state.status, other.state.status]).toEqual([403, 403]);
  });

  it('takes a message of 65,535 bytes from a device and closes at one more', async () => {
    const desktop = await core();
    const device = phone();
    await expect.poll(() => desktop.got.length).toBe(2);
    device.ws.send(Buffer.alloc(RELAY_LIMITS.payloadBytes));
    await expect.poll(() => desktop.got.length).toBe(3);
    device.ws.send(Buffer.alloc(RELAY_LIMITS.payloadBytes + 1));
    await expect.poll(() => device.state.code).toBe(1009);
    await expect.poll(() => decodeStream(desktop.got[3] as Buffer)?.kind).toBe('close');
  });

  it('says to come back when it stops', async () => {
    const desktop = await core();
    const device = phone();
    await expect.poll(() => desktop.got.length).toBe(2);
    await relay.close();
    await expect.poll(() => [desktop.state.code, device.state.code]).toEqual([1012, 1012]);
  });
});

describe('webhooks', () => {
  const withHook = { ingress: true, ingressPaths: [sha(`hooks/${TOKEN}`)] };
  type Frame = { ingressId: number; headers: Record<string, string>; bodyChunk: string };
  const frames = (desktop: { got: (string | Buffer)[] }) =>
    desktop.got.slice(1).map((text) => JSON.parse(String(text)) as Frame);

  it('L24 AC 32: hands a request to the Core and its status back, without the other headers', async () => {
    const desktop = await core(withHook);
    const answer = http('POST', HOOK, Buffer.from('{"a":1}'), {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': 'sha256=1',
      Cookie: 'sekret',
      'X-Forwarded-For': '192.0.2.1',
    });
    await expect
      .poll(() => frames(desktop))
      .toMatchObject([
        {
          headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=1' },
          bodyChunk: Buffer.from('{"a":1}').toString('base64'),
          last: true,
        },
      ]);
    expect(Object.keys(frames(desktop)[0]?.headers ?? {})).toHaveLength(2);
    desktop.ws.send(JSON.stringify({ type: 'ingress-answer', ingressId: 1, status: 202 }));
    expect(await answer).toMatchObject({ status: 202, body: '' });
  });

  it('L24 AC 32: 413 for a body of 2 MiB, with and without its length', async () => {
    const desktop = await core(withHook);
    const body = Buffer.alloc(2 * 1024 * 1024, 65);
    expect((await http('POST', HOOK, body)).status).toBe(413);
    expect(frames(desktop)).toEqual([]);
    expect((await http('POST', HOOK, body, { 'Transfer-Encoding': 'chunked' })).status).toBe(413);
    await expect
      .poll(() => frames(desktop).at(-1))
      .toEqual({
        type: 'ingress-cancel',
        ingressId: 1,
      });
  });

  it('L24 AC 38: 503 while the Core is away, no answer to the 31st, 404 for another room', async () => {
    const answers = await Promise.allSettled(
      Array.from({ length: 40 }, () => http('POST', HOOK, Buffer.from('x'))),
    );
    const got = answers.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : []));
    expect(got).toHaveLength(30);
    expect(got.every(({ status }) => status === 503)).toBe(true);
    expect(got[0]?.headers['retry-after']).toBe('60');
    expect((await http('POST', HOOK.replace(ROOM, 'b'.repeat(43)))).status).toBe(404);
    expect((await http('GET', HOOK)).status).toBe(405);
  });

  it('tells the Core when the vendor hangs up', async () => {
    const desktop = await core(withHook);
    const raw = connect(relay.port, '127.0.0.1');
    raw.write(`POST ${HOOK} HTTP/1.1\r\nHost: x\r\nContent-Length: 100000\r\n\r\n`);
    raw.write(Buffer.alloc(50_000));
    await expect.poll(() => frames(desktop).length).toBe(1);
    raw.destroy();
    await expect
      .poll(() => frames(desktop).at(-1))
      .toEqual({
        type: 'ingress-cancel',
        ingressId: 1,
      });
  });

  it('L24 AC 32: the log has counts and statuses only', async () => {
    const desktop = await core(withHook);
    void http('POST', HOOK, Buffer.from('body-canary'), { 'Koda-Signature': 'head-canary' });
    await expect.poll(() => frames(desktop).length).toBe(1);
    desktop.ws.send(JSON.stringify({ type: 'ingress-answer', ingressId: 1, status: 401 }));
    await http('GET', `/r/${ROOM}/path-canary`);
    await expect.poll(() => (log.flush(), lines.join())).toContain('webhook.401');
    expect(lines.join()).not.toMatch(/canary|hooks|127\.0\.0\.1/);
  });
});
