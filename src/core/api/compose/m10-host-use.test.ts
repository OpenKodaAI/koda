import { mkdirSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { shortFolder } from '../../../../test/fixtures/short-folder';
import { desktopFixture, POLL } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';

/** What goes over the link of a host in the composed Core: ports, numbers and folders. */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function open() {
  const t = await desktop();
  const hosts = hostsOf(t);
  const home = shortFolder('koda-host-');
  onTestFinished(() => {
    rmSync(home, { recursive: true, force: true });
  });
  const web = createServer((_, answer) => answer.end('ahoy'));
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise((resolve) => web.close(() => resolve())));
  const { port } = web.address() as AddressInfo;
  const fake = await hosts.server({ home });
  const id = await hosts.add('studio', fake);
  await hosts.trust(id, fake);
  return { t, hosts, home, fake, id, port };
}
const get = (url: string) =>
  new Promise<string>((resolve, reject) => {
    request(url, { agent: false }, (answer) => void text(answer).then(resolve, reject))
      .on('error', reject)
      .end();
  });

it('L24b AC 17: a port of a host opens here and goes with the host', async () => {
  const { t, id, port } = await open();
  const { forwards } = t.client.hosts;
  const { value } = await forwards.open({ hostId: id, remotePort: port });
  // The server of this test has the number on this computer too.
  expect(value).toMatchObject({ hostId: id, remotePort: port, state: 'open' });
  expect(value.localPort).not.toBe(port);
  expect(await get(value.localUrl)).toBe('ahoy');
  expect(await forwards.list({ hostId: id })).toEqual([value]);
  await expect(forwards.open({ hostId: 'hst_local', remotePort: port })).rejects.toMatchObject({
    data: { code: 'host.not_found' },
  });
  await t.client.hosts.archive({ id });
  expect(await forwards.list({})).toEqual([]);
  await expect(get(value.localUrl)).rejects.toThrow();
});

it.skipIf(process.platform === 'win32')(
  'L24b §3.1: shows the folders of a host and how busy it is, also after everything of Koda went',
  async () => {
    const { t, home, id } = await open();
    mkdirSync(join(home, 'code'));
    // Koda asks the programs of the host for their versions, and some write in the home then.
    const names = async () =>
      (await t.client.hosts.browse({ id, path: '~' })).entries
        .map(({ name }) => name)
        .filter((name) => !['.local', '.cache', '.config'].includes(name));
    expect(await names()).toEqual(['.koda', 'code']);
    const stop = new AbortController();
    const frames = await t.client.hosts.metrics({ id }, { signal: stop.signal });
    t.clock.advance(0);
    for await (const frame of frames) {
      expect(frame).toMatchObject({
        type: 'items',
        items: [{ diskTotalBytes: expect.any(Number) }],
      });
      break;
    }
    stop.abort();
    expect((await t.client.hosts.list({})).find((host) => host.id === id)?.metrics).toMatchObject({
      load1: expect.any(Number),
    });
    await t.client.hosts.forget({ id });
    expect(await names()).toEqual(['.koda', 'code']);
  },
);

it.skipIf(process.platform === 'win32')(
  'L08 AC 40: the card of a host without a helper build names the shell supervisor',
  async () => {
    const { t, id } = await open();
    await expect
      .poll(async () => {
        t.clock.advance(0);
        return (await t.client.hosts.get({ id })).capabilities?.posix;
      }, POLL)
      .toEqual({ supervisor: 'sh' });
  },
);
