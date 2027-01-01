import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPublicKey,
  randomBytes,
  verify,
} from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { TEST_TLS, startConnectProxy } from '../fake-provider-http';

/**
 * A push service on this machine and the browser it delivers to, written from RFC 8291, 8188 and
 * 8292. Koda reaches it as it reaches a real one: the name resolves to a public address, that
 * address is checked, and only then the proxy of the test leads here (R4484).
 */

export const PUBLIC = '93.184.216.34';
export const ENDPOINT = `https://${TEST_TLS.host}/push/`;

const hmac = (key: Uint8Array, ...parts: (string | Uint8Array)[]) => {
  const mac = createHmac('sha256', key);
  for (const part of parts) mac.update(part);
  return mac.digest();
};
/** One round of HKDF is enough for each size here. */
const expand = (key: Uint8Array, info: string | Uint8Array, size: number) =>
  hmac(key, info, Uint8Array.of(1)).subarray(0, size);

/** `PushManager.subscribe` of one browser. */
export function createBrowser(name = 'phone') {
  const ecdh = createECDH('prime256v1');
  const point = ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    subscription: {
      endpoint: ENDPOINT + name,
      p256dh: point.toString('base64url'),
      auth: auth.toString('base64url'),
    },
    /** What `event.data` of the service worker holds. */
    open(body: Buffer): Buffer {
      const salt = body.subarray(0, 16);
      const idEnd = 21 + body.readUInt8(20);
      const sender = body.subarray(21, idEnd);
      const shared = hmac(auth, ecdh.computeSecret(sender));
      const info = Buffer.concat([Buffer.from('WebPush: info\0'), point, sender]);
      const material = hmac(salt, expand(shared, info, 32));
      const key = expand(material, 'Content-Encoding: aes128gcm\0', 16);
      const nonce = expand(material, 'Content-Encoding: nonce\0', 12);
      const record = body.subarray(idEnd);
      const decipher = createDecipheriv('aes-128-gcm', key, nonce);
      decipher.setAuthTag(record.subarray(-16));
      const plain = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
      return plain.subarray(0, plain.lastIndexOf(2));
    },
  };
}
export type Browser = ReturnType<typeof createBrowser>;

export interface Pushed {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

/** The claims of a sender, when its signature is good for the key it names. */
export function senderOf({ headers }: Pushed): { key: string; claims: Record<string, unknown> } {
  const [, token = '', key = ''] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.authorization ?? '') ?? []; // prettier-ignore
  const [head = '', claims = '', signature = ''] = token.split('.');
  const point = Buffer.from(key, 'base64url');
  const part = (from: number) => point.subarray(from, from + 32).toString('base64url');
  const jwk = { kty: 'EC', crv: 'P-256', x: part(1), y: part(33) };
  const good = verify(
    'sha256',
    Buffer.from(`${head}.${claims}`),
    { key: createPublicKey({ format: 'jwk', key: jwk }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  if (!good) throw new Error('the sender is not who it says');
  const parsed = JSON.parse(Buffer.from(claims, 'base64url').toString()) as Record<string, unknown>;
  return { key, claims: parsed };
}

export async function startPushServer() {
  const pushed: Pushed[] = [];
  let answer = (_req: IncomingMessage, res: ServerResponse) => void res.writeHead(201).end();
  const server: Server = createServer({ key: TEST_TLS.key, cert: TEST_TLS.cert }, (req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      pushed.push({ path: req.url ?? '', headers: req.headers, body: Buffer.concat(parts) });
      answer(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const proxy = await startConnectProxy('tunnel', (server.address() as AddressInfo).port);
  return {
    pushed,
    connects: proxy.connects,
    respond(next: typeof answer) {
      answer = next;
    },
    status: (code: number) => (answer = (_req, res) => void res.writeHead(code).end()),
    network: {
      proxy: { httpsProxy: proxy.url },
      testPreviewCa: TEST_TLS.cert,
      resolver: (host: string) =>
        Promise.resolve([
          host === 'inside.example' ? '10.0.0.5' : host === 'here.example' ? '127.0.0.1' : PUBLIC,
        ]),
    },
    async close() {
      await proxy.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
export type PushServer = Awaited<ReturnType<typeof startPushServer>>;
