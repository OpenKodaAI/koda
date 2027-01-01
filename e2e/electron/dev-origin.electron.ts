import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { expect } from '@playwright/test';
import { test } from './desktop';

async function devServer(other: string) {
  const server = createServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: other + '/target' }).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><title>Local renderer</title>');
  });
  const socket = new WebSocketServer({ server });
  socket.on('connection', (client) => {
    client.send('vite');
    client.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing dev port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      socket.close();
      server.close();
      await once(server, 'close');
    },
  };
}

test('L03 §5.8: the dev session can load the configured origin and rejects a second loopback server', async ({
  desktop,
}) => {
  const other = await desktop.provider([() => ({ status: 200 })]);
  const dev = await devServer(other.url);
  try {
    const app = await desktop.launch({ renderer: dev.url });
    try {
      await app.firstWindow();
      await expect
        .poll(() => app.windows().some((page) => page.url() === dev.url + '/'))
        .toBe(true);
      const page = app.windows().find((p) => p.url() === dev.url + '/');
      if (!page) throw new Error('missing dev renderer');
      const greeting = await page.evaluate(
        () =>
          new Promise<string>((done) => {
            const socket = new WebSocket(location.origin.replace(/^http/, 'ws'));
            socket.onmessage = ({ data }) => done(String(data));
            socket.onerror = () => done('blocked');
          }),
      );
      expect(greeting).toBe('vite');
      const result = await app.evaluate(
        async ({ BrowserWindow }, [origin, blocked]) => {
          const ui = BrowserWindow.getAllWindows().find(
            (w) => w.webContents.getURL() === origin + '/',
          )?.webContents.session;
          if (!ui) throw new Error('missing dev session');
          const local = await ui.fetch(origin + '/entry');
          const policy = local.headers.get('content-security-policy');
          const next = await ui.fetch(blocked + '/image').then(
            (reply) => reply.status,
            (error: unknown) => (error instanceof Error ? error.message : 'unknown'),
          );
          return { local: local.status, policy, next };
        },
        [dev.url, other.url] as const,
      );
      expect(result.local).toBe(200);
      expect(result.policy).toContain("default-src 'self'");
      expect(result.next).toBe('net::ERR_BLOCKED_BY_CLIENT');
      expect(other.requests).toHaveLength(0);
      const redirects = await app.evaluateHandle(({ BrowserWindow }, origin) => {
        const contents = BrowserWindow.getAllWindows().find(
          (w) => w.webContents.getURL() === origin + '/',
        )?.webContents;
        if (!contents) throw new Error('missing dev session');
        const blocked: string[] = [];
        contents.once('will-redirect', (event) => {
          if (event.defaultPrevented) blocked.push(event.url);
          event.preventDefault();
        });
        return blocked;
      }, dev.url);
      await page.evaluate(() => location.assign('/redirect'));
      await expect
        .poll(() => redirects.evaluate((urls) => urls.slice()))
        .toEqual([other.url + '/target']);
      await redirects.dispose();
      expect(other.requests).toHaveLength(0);
      expect(page.url()).toBe(dev.url + '/');
    } finally {
      await app.close();
    }
  } finally {
    await dev.close();
  }
});
