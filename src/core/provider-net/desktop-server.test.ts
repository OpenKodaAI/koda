import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { startFakeProviderServer } from '../../../test/fake-provider-http';
import { policy, testFunnel } from './testing';

/** What a host does with the address of a model server that is on its desktop (L24b §5.15). */

async function onSocket() {
  const folder = mkdtempSync(join(tmpdir(), 'koda-way-'));
  const socketPath = join(folder, 's');
  const heard: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    heard.push(req.headers.host);
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  onTestFinished(() => {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return { socketPath, heard };
}
async function somebodyElse() {
  const server = await startFakeProviderServer();
  onTestFinished(() => server.close());
  return server;
}

it.skipIf(process.platform === 'win32')(
  'L24b §5.15: a local server is asked over the way that the desktop opened',
  async () => {
    const { socketPath, heard } = await onSocket();
    const asked: string[] = [];
    const { funnel } = testFunnel({
      desktopServer: (origin) => {
        asked.push(origin);
        return Promise.resolve({ socketPath });
      },
    });
    const url = 'http://127.0.0.1:11434/api/tags';
    const { response } = await funnel.send({ url }, policy({ local: true }));
    expect(response.status).toBe(200);
    expect(asked).toEqual(['http://127.0.0.1:11434']);
    // The server checks who it is asked as, so it hears the name that the person gave it.
    expect(heard).toEqual(['127.0.0.1:11434']);
  },
);

it('L24b §5.15: without a way nothing on that port of the host is asked', async () => {
  const other = await somebodyElse();
  const { funnel } = testFunnel({ desktopServer: () => Promise.resolve(undefined) });
  await expect(
    funnel.send({ url: `${other.url}/v1/models` }, policy({ local: true })),
  ).rejects.toMatchObject({ code: 'provider.local_unreachable' });
  expect(other.requests).toEqual([]);
});

it('L24b §5.15: a port is dialled on the loopback of the host', async () => {
  const forwarded = await somebodyElse();
  const { funnel } = testFunnel({
    desktopServer: () => Promise.resolve({ port: Number(new URL(forwarded.url).port) }),
  });
  await funnel.send({ url: 'http://127.0.0.1:1/v1/models' }, policy({ local: true }));
  expect(forwarded.requests.map(({ headers }) => headers['host'])).toEqual(['127.0.0.1:1']);
});

it('L24b §5.15: a vendor is never asked over it', async () => {
  const vendor = await somebodyElse();
  const { funnel } = testFunnel({
    desktopServer: () => Promise.reject(new Error('nobody asks for this')),
  });
  const { response } = await funnel.send({ url: `${vendor.url}/v1/models` }, policy());
  expect(response.status).toBe(200);
});
