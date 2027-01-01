import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ATTACH_PATH,
  DEFAULT_ATTACH_PORT,
  attachAnswer,
  attachConfigFromEnv,
  kodaAttach,
} from '../../scripts/vite-koda-attach';

const SERVER_PORT = 5173;
const config = { corePort: 7400, dataDir: '/data/dev', serverPort: SERVER_PORT };
const token = (path: string) =>
  path === join('/data/dev', 'dev-attach.token') ? 'tok\n' : undefined;
const sameOrigin = { 'sec-fetch-site': 'same-origin', host: `localhost:${SERVER_PORT}` };

describe('kodaAttach (L30 §5.1 rule 2)', () => {
  it('L30 AC 26: 403 when Sec-Fetch-Site is cross-site or missing', () => {
    expect(attachAnswer({ ...sameOrigin, 'sec-fetch-site': 'cross-site' }, config, token)).toEqual({
      status: 403,
    });
    expect(attachAnswer({ host: sameOrigin.host }, config, token)).toEqual({ status: 403 });
  });

  it('L30 AC 26: 403 when Host is not loopback on the dev-server port', () => {
    for (const host of ['evil.example:5173', '192.168.1.4:5173', 'localhost:5174', 'localhost']) {
      expect(attachAnswer({ ...sameOrigin, host }, config, token), host).toEqual({ status: 403 });
    }
  });

  it('L30 AC 26: answers the Core url and the token read from dev-attach.token', () => {
    for (const host of ['localhost:5173', '127.0.0.1:5173', '[::1]:5173']) {
      expect(attachAnswer({ ...sameOrigin, host }, config, token)).toEqual({
        status: 200,
        body: { url: 'ws://127.0.0.1:7400/rpc', token: 'tok' },
      });
    }
  });

  it('answers 404 while no Core has written a token', () => {
    expect(attachAnswer(sameOrigin, config, () => undefined)).toEqual({ status: 404 });
  });

  it('reads KODA_ATTACH_PORT and KODA_DATA_DIR, with the dev:core defaults', () => {
    // `dataDir` is resolved like the dev:core script resolves it: an absolute path of this
    // machine (`D:\repo\.koda-dev-data` on Windows for a `/repo` root on drive D).
    expect(attachConfigFromEnv({}, '/repo', 5173)).toEqual({
      corePort: DEFAULT_ATTACH_PORT,
      dataDir: resolve('/repo', '.koda-dev-data'),
      serverPort: 5173,
    });
    expect(
      attachConfigFromEnv({ KODA_ATTACH_PORT: '7999', KODA_DATA_DIR: '/tmp/d' }, '/repo', 5173),
    ).toMatchObject({ corePort: 7999, dataDir: resolve('/tmp/d') });
    expect(attachConfigFromEnv({ KODA_DATA_DIR: 'rel' }, '/repo', 5173).dataDir).toBe(
      resolve('/repo', 'rel'),
    );
    expect(attachConfigFromEnv({ KODA_ATTACH_PORT: 'x' }, '/repo', 5173).corePort).toBe(
      DEFAULT_ATTACH_PORT,
    );
  });

  it('is a dev-server plugin only (absent from build:web)', () => {
    expect(kodaAttach('/repo').apply).toBe('serve');
  });
});

describe('the policy of the page (L03 §5.8, L30 §5.1 rule 4)', () => {
  const page = readFileSync(resolve('src/renderer/index.html'), 'utf8');

  it('a build connects to its own origin only', () => {
    expect(page).toContain("connect-src 'self'\"");
  });

  it('the dev server adds the address of the attached Core and nothing else', () => {
    const hook = kodaAttach('/repo').transformIndexHtml as (html: string) => string;
    expect(hook(page)).toBe(
      page.replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:7317"),
    );
  });
});

describe('kodaAttach middleware', () => {
  let server: Server | undefined;
  let dataDir: string | undefined;
  afterEach(() => {
    server?.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    server = undefined;
    dataDir = undefined;
  });

  it('serves the answer over HTTP with no-store', async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'koda-attach-'));
    writeFileSync(join(dataDir, 'dev-attach.token'), 'abc');
    process.env['KODA_DATA_DIR'] = dataDir;
    const handlers: ((req: unknown, res: unknown) => void)[] = [];
    const plugin = kodaAttach('/repo');
    const hook = plugin.configureServer as (server: unknown) => void;
    let port = 0;
    hook({
      config: {
        server: {
          get port() {
            return port;
          },
        },
      },
      middlewares: {
        use: (_path: string, fn: (req: unknown, res: unknown) => void) => handlers.push(fn),
      },
    });
    server = createServer((req, res) => {
      if (req.url === ATTACH_PATH) handlers[0]?.(req, res);
      else res.end();
    });
    await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
    const address = server.address();
    port = typeof address === 'object' && address ? address.port : 0;
    try {
      const response = await fetch(`http://127.0.0.1:${port}${ATTACH_PATH}`, {
        headers: { 'Sec-Fetch-Site': 'same-origin' },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ url: 'ws://127.0.0.1:7317/rpc', token: 'abc' });
    } finally {
      delete process.env['KODA_DATA_DIR'];
    }
  });
});
