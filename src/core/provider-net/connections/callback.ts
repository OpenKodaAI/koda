import { createServer } from 'node:http';
import { KODA_OAUTH_REDIRECTS } from '@koda/contracts/oauth';
import { KodaError, ownListener } from '../../kernel';
import type { OAuthCallback, OAuthListener } from '../connection-transport';

const page =
  '<!doctype html><meta charset="utf-8"><title>Koda</title><p lang="en">Return to Koda.</p><p lang="pt-BR">Volte ao Koda.</p>';

export async function bindOAuthCallback(
  port: number,
  state: string,
  signal: AbortSignal,
  host: '127.0.0.1' | 'localhost' = '127.0.0.1',
): Promise<OAuthCallback | null> {
  let finish: (result: URLSearchParams | null) => void = () => {};
  const callback = new Promise<URLSearchParams | null>((resolve) => {
    finish = resolve;
  });
  let uri = '';
  let settled = false;
  const close = () => {
    if (settled) return;
    settled = true;
    signal.removeEventListener('abort', close);
    server.close();
    server.closeAllConnections();
    finish(null);
  };
  const server = createServer(
    { maxHeaderSize: 16384, requestTimeout: 10000, headersTimeout: 5000 },
    (req, res) => {
      res.setHeader('Connection', 'close');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      const url = URL.parse(req.url ?? '', uri);
      const valid =
        !settled &&
        req.method === 'GET' &&
        req.headers.host === new URL(uri).host &&
        req.url?.startsWith('/oauth/callback?') &&
        url?.searchParams.getAll('state').length === 1 &&
        url.searchParams.get('state') === state;
      if (!valid) {
        res.writeHead(400).end();
        return;
      }
      settled = true;
      signal.removeEventListener('abort', close);
      server.close();
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(page, () => server.closeAllConnections());
      finish(url.searchParams);
    },
  );
  server.maxConnections = 16;
  ownListener(server);
  const ready = await new Promise<boolean>((resolve) => {
    server.on('error', () => {
      resolve(false);
      close();
    });
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => resolve(true));
  });
  const address = server.address();
  if (!ready || typeof address !== 'object' || !address) return null;
  uri = 'http://' + host + ':' + address.port + '/oauth/callback';
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  return { uri, ephemeral: port === 0, callback, close };
}

export const listenOAuth: OAuthListener = async ({ state, signal, ephemeral, host }) => {
  const ports = KODA_OAUTH_REDIRECTS.map((uri) => Number(new URL(uri).port));
  if (ephemeral) ports.push(0);
  for (const port of ports) {
    signal.throwIfAborted();
    const listener = await bindOAuthCallback(port, state, signal, host);
    if (listener) return listener;
  }
  throw new KodaError('mcp.oauth_ports_unavailable');
};
