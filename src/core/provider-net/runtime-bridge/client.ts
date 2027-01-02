import { Buffer } from 'node:buffer';
import { Agent, request } from 'node:http';
import type { Socket } from 'node:net';
import * as z from 'zod';
import type { Clock } from '../../kernel';
import {
  bytes,
  decode,
  mac,
  proof,
  random32,
  readBounded,
  reject,
  same,
  type Random,
} from './proof';

const challenge = z.strictObject({ nonceS: bytes, proofS: z.string().max(64) });
export type BridgeEndpoint = { port: number } | { socketPath: string };
export async function sendRuntimeRequest(
  d: {
    clock: Clock;
    random: Random;
    endpoint: BridgeEndpoint;
    token: string;
    /** Closes the connection, and with it the call on the other side. */
    signal?: AbortSignal;
  },
  path: '/mcp' | '/pre-tool-use',
  body: Buffer,
) {
  const identity = decode(d.token);
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const deadline = new AbortController();
  const cancel = d.clock.setTimer(10_000, () => deadline.abort());
  const signal = d.signal ? AbortSignal.any([deadline.signal, d.signal]) : deadline.signal;
  let socket: Socket | undefined;
  function post(url: string, payload: Buffer, auth?: string) {
    return new Promise<{ body: Buffer; auth: string | string[] | undefined }>((resolve, fail) => {
      const r = request(
        {
          ...d.endpoint,
          host: '127.0.0.1',
          path: url,
          method: 'POST',
          agent,
          signal,
          headers: { 'Content-Type': 'application/json', ...(auth ? { 'X-Koda-Auth': auth } : {}) },
        },
        (res) => {
          if (res.statusCode !== 200 && res.statusCode !== 202) {
            res.destroy();
            fail(reject());
            return;
          }
          void readBounded(res, auth ? 8_388_608 : 1024).then(
            (body) => resolve({ body, auth: res.headers['x-koda-auth'] }),
            fail,
          );
        },
      );
      r.on('error', fail);
      r.on('information', (info) => {
        if (auth && info.statusCode === 102) cancel();
      });
      r.on('socket', (current) => {
        if (socket && current !== socket) {
          r.destroy(reject());
          return;
        }
        socket = current;
        r.end(payload);
      });
    });
  }
  try {
    const nonceC = random32(d.random);
    const first = await post(
      '/challenge',
      Buffer.from(JSON.stringify({ v: 1, role: 'client', nonceC: nonceC.toString('base64url') })),
    );
    const { nonceS, proofS } = challenge.parse(JSON.parse(first.body.toString()));
    const pair = { nonceC, nonceS };
    if (!same(proof(identity, pair, 'server'), proofS)) throw reject();
    await post('/proof', Buffer.from(JSON.stringify({ proofC: proof(identity, pair, 'client') })));
    const result = await post(path, body, mac(identity, pair, 'req', path, body));
    if (!same(mac(identity, pair, 'res', path, result.body), result.auth)) throw reject();
    return result.body;
  } catch {
    throw reject();
  } finally {
    cancel();
    agent.destroy();
    identity.key.fill(0);
  }
}
