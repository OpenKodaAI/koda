import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';

/** Web sites on this computer for the tests of the browser. */

export type Site = string | ((request: IncomingMessage, response: ServerResponse) => void);

/** Every name of a test in one server. The keys are host and path, such as `shop.test/cart`. */
export async function localSites() {
  const sites: Record<string, Site> = {};
  const server = createServer((request, response) => {
    const site = sites[`${request.headers.host ?? ''}${request.url ?? ''}`];
    if (typeof site === 'function') return site(request, response);
    response.statusCode = site === undefined ? 404 : 200;
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><title>Shop</title><body>${site ?? 'nothing here'}</body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    sites,
    port: (server.address() as AddressInfo).port,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

const SERVER = `
const pages = JSON.parse(process.argv[1]);
const seen = [];
const server = require('node:http').createServer((request, reply) => {
  if (request.url === '/seen') return reply.end(JSON.stringify(seen));
  seen.push(request.method + ' ' + request.url);
  const page = pages[request.url];
  if (page === undefined) return reply.writeHead(404).end();
  if (page.file) reply.setHeader('content-disposition', 'attachment; filename="' + page.file + '"');
  else reply.setHeader('content-type', 'text/html; charset=utf-8');
  reply.end(page.file ? page.text : '<!doctype html><title>Shop</title>' + page);
});
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
`;

/** A site in a process of its own, because Koda refuses each port of the Core. */
export async function siteProcess(pages: Record<string, string | { file: string; text: string }>) {
  const child = spawn(process.execPath, ['-e', SERVER, JSON.stringify(pages)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  onTestFinished(() => void child.kill('SIGKILL'));
  const [line] = (await once(child.stdout, 'data')) as [Buffer];
  const url = `http://127.0.0.1:${line.toString().trim()}`;
  return {
    url,
    seen: async () => (await (await fetch(`${url}/seen`)).json()) as string[],
  };
}
