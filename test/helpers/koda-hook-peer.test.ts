import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { hookAnswer } from '../fixtures/runtime-helper';
import { run } from './program';

/**
 * A peer that speaks HTTP by hand, so that it can break one rule at a time. It holds the right key
 * unless a case says otherwise: the program must not believe an answer only because the key fits.
 */
const KEY = randomBytes(32);
const TOKEN = 'prc_TEST.' + KEY.toString('base64url');
const DENY = { code: 0, out: hookAnswer('deny') + '\n', err: '' };
const ALLOW = Buffer.from(hookAnswer('allow'));
const TOOL = '{"tool_name":"Bash"}';

const hmac = (key: Buffer, ...parts: (string | Buffer)[]) =>
  parts.reduce((h, part) => h.update(part), createHmac('sha256', key)).digest('base64url');

interface Rules {
  key?: Buffer;
  challenge?(right: string): string;
  answer?(right: { mac: string; body: Buffer }): string | Buffer | (string | Buffer)[];
  /** Says nothing at this step. */
  silent?: '/challenge' | '/proof' | '/pre-tool-use';
  split?: boolean;
}

const json = (text: string) =>
  `HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`;
const signed = (mac: string, body: string | Buffer, head = `Content-Length: ${body.length}\r\n`) =>
  Buffer.concat([
    Buffer.from(`HTTP/1.1 200 OK\r\nX-Koda-Auth: ${mac}\r\n${head}\r\n`),
    Buffer.from(body),
  ]);

async function peer(rules: Rules) {
  const key = rules.key ?? KEY;
  const seen: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    let held = Buffer.alloc(0);
    let nonces = Buffer.alloc(0);
    sockets.add(socket);
    socket.on('error', () => undefined);
    const send = (parts: string | Buffer | (string | Buffer)[]) => {
      const all = Array.isArray(parts) ? parts : [parts];
      for (const part of all) {
        const bytes = typeof part === 'string' ? Buffer.from(part) : part;
        if (rules.split) for (const byte of bytes) socket.write(Buffer.of(byte));
        else socket.write(bytes);
      }
    };
    socket.on('data', (part: Buffer) => {
      held = Buffer.concat([held, part]);
      const end = held.indexOf('\r\n\r\n');
      const head = held.toString('latin1', 0, Math.max(end, 0));
      const size = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? NaN);
      if (end < 0 || held.length < end + 4 + size) return;
      const path = head.split(' ')[1] ?? '';
      const body = held.subarray(end + 4, end + 4 + size);
      held = held.subarray(end + 4 + size);
      seen.push(path);
      if (rules.silent === path) return;
      if (path === '/challenge') {
        const { nonceC } = JSON.parse(body.toString()) as { nonceC: string };
        const nonceS = randomBytes(32);
        nonces = Buffer.concat([Buffer.from(nonceC, 'base64url'), nonceS]);
        const proofS = hmac(key, 'koda-bridge-v1prc_TEST', nonces, Buffer.alloc(8), 'server');
        const right = JSON.stringify({ nonceS: nonceS.toString('base64url'), proofS });
        send(rules.challenge?.(right) ?? json(right));
      } else if (path === '/proof') send(json('{}'));
      else {
        const counter = Buffer.from('0000000000000001', 'hex');
        const digest = createHash('sha256').update(ALLOW).digest();
        const mac = hmac(key, 'res', nonces, counter, 'POST', '/pre-tool-use', digest);
        send(rules.answer?.({ mac, body: ALLOW }) ?? signed(mac, ALLOW));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const answer = await run('koda-hook', ['--port', String(port)], TOOL, {
    KODA_BRIDGE_TOKEN: TOKEN,
  });
  return { answer, seen };
}

const chunk = (body: Buffer, size = body.length.toString(16)) =>
  Buffer.concat([Buffer.from(size + '\r\n'), body, Buffer.from('\r\n0\r\n\r\n')]);
const CHUNKED = 'Transfer-Encoding: chunked\r\n';

describe('koda-hook and its peer', () => {
  it.each<{ name: string; rules: Rules }>([
    { name: 'a right answer', rules: {} },
    { name: 'an answer that comes byte by byte', rules: { split: true } },
    {
      name: 'an answer in chunks',
      rules: { answer: ({ mac, body }) => signed(mac, chunk(body), CHUNKED) },
    },
    {
      name: 'notes that a person decides',
      rules: {
        answer: ({ mac, body }) =>
          Buffer.concat([Buffer.from('HTTP/1.1 102 Processing\r\n\r\n'), signed(mac, body)]),
      },
    },
  ])('takes $name', async ({ rules }) => {
    const { answer, seen } = await peer(rules);
    expect(answer.out).toBe(hookAnswer('allow') + '\n');
    expect(seen).toEqual(['/challenge', '/proof', '/pre-tool-use']);
  });

  it.each<{ name: string; rules: Rules }>([
    { name: 'without the key', rules: { key: randomBytes(32) } },
    {
      name: 'that repeats the proof member',
      rules: { challenge: (r) => json(r.replace('}', `,"proofS":"${'A'.repeat(43)}"}`)) },
    },
    {
      name: 'without a proof',
      rules: { challenge: () => json('{"nonceS":"' + 'A'.repeat(43) + '"}') },
    },
    {
      name: 'with a short nonce',
      rules: { challenge: (r) => json(r.replace(/"nonceS":"./, '"nonceS":"')) },
    },
    { name: 'that is not JSON', rules: { challenge: () => json('ok') } },
    {
      name: 'that refuses',
      rules: { challenge: () => 'HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n' },
    },
    { name: 'that speaks HTTP/1.0', rules: { challenge: (r) => json(r).replace('/1.1', '/1.0') } },
    {
      name: 'that asks for patience before its proof',
      rules: { challenge: (r) => 'HTTP/1.1 102 Processing\r\n\r\n' + json(r) },
    },
    { name: 'that answers too much', rules: { challenge: (r) => json(r + ' '.repeat(1024)) } },
    { name: 'that answers twice', rules: { challenge: (r) => json(r) + json(r) } },
  ])('L24b AC 89: sends no call to a peer $name', async ({ rules }) => {
    const { answer, seen } = await peer(rules);
    expect(answer).toEqual(DENY);
    expect(seen).not.toContain('/pre-tool-use');
  });

  it.each<{ name: string; answer: NonNullable<Rules['answer']> }>([
    { name: 'without a MAC', answer: ({ body }) => json(body.toString()) },
    { name: 'with a wrong MAC', answer: ({ body }) => signed('A'.repeat(43), body) },
    { name: 'with a long MAC', answer: ({ mac, body }) => signed(mac + 'A', body) },
    {
      name: 'with two MACs',
      answer: ({ mac, body }) =>
        signed(mac, body, `Content-Length: ${body.length}\r\nX-Koda-Auth: ${mac}\r\n`),
    },
    { name: 'with another body', answer: ({ mac }) => signed(mac, hookAnswer('ask')) },
    {
      name: 'with two lengths',
      answer: ({ mac, body }) => signed(mac, body, `Content-Length: ${body.length}\r\n`.repeat(2)),
    },
    {
      name: 'with a length and chunks',
      answer: ({ mac, body }) => signed(mac, chunk(body), CHUNKED + 'Content-Length: 5\r\n'),
    },
    { name: 'without a length', answer: ({ mac, body }) => signed(mac, body, '') },
    {
      name: 'with a negative length',
      answer: ({ mac, body }) => signed(mac, body, 'Content-Length: -1\r\n'),
    },
    {
      name: 'with a length that is too long',
      answer: ({ mac, body }) => signed(mac, body, 'Content-Length: 99999999999999999999\r\n'),
    },
    {
      name: 'with a coding it does not know',
      answer: ({ mac, body }) => signed(mac, body, 'Transfer-Encoding: gzip\r\n'),
    },
    {
      name: 'with a header on two lines',
      answer: ({ mac, body }) =>
        signed(mac, body, `Content-Length: ${body.length}\r\nX-A: b\r\n c: d\r\n`),
    },
    {
      name: 'with a line end without its return',
      answer: ({ mac, body }) => signed(mac, body, `X-A: b\nContent-Length: ${body.length}\r\n`),
    },
    {
      name: 'with a chunk size that is no number',
      answer: ({ mac, body }) => signed(mac, chunk(body, 'zz'), CHUNKED),
    },
    {
      name: 'with a chunk size of nothing',
      answer: ({ mac, body }) => signed(mac, chunk(body, ''), CHUNKED),
    },
    {
      name: 'with a chunk size that is too large',
      answer: ({ mac, body }) => signed(mac, chunk(body, 'fffffffff'), CHUNKED),
    },
    {
      name: 'with a chunk that is shorter than it says',
      answer: ({ mac, body }) => signed(mac, chunk(body, (body.length - 1).toString(16)), CHUNKED),
    },
    {
      name: 'with a trailer',
      answer: ({ mac, body }) =>
        signed(
          mac,
          Buffer.concat([chunk(body).subarray(0, -2), Buffer.from('X: y\r\n\r\n')]),
          CHUNKED,
        ),
    },
    {
      name: 'with status 500',
      answer: ({ mac, body }) => signed(mac, body).toString().replace('200 OK', '500 No'),
    },
    {
      name: 'with a head that never ends',
      answer: () => 'HTTP/1.1 200 OK\r\n' + 'X-A: b\r\n'.repeat(8192),
    },
  ])('L24b AC 89, L05 AC 36: believes no answer $name', async ({ answer }) => {
    expect((await peer({ answer })).answer).toEqual(DENY);
  });

  it('gives a silent peer ten seconds in all', async () => {
    const began = performance.now();
    const all = (['/challenge', '/proof', '/pre-tool-use'] as const).map((silent) =>
      peer({ silent }),
    );
    for (const { answer } of await Promise.all(all)) expect(answer).toEqual(DENY);
    const took = performance.now() - began;
    expect(took).toBeGreaterThan(9500);
    expect(took).toBeLessThan(14_000);
  }, 60_000);
});
