import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  startConnectProxy,
  startTlsUpstream,
  TEST_TLS,
} from '../../../../../test/fake-provider-http/tunnel';
import { createIdGenerator, FakeClock } from '../../../kernel';
import { fakeWindows, hasPowerShell } from '../../windows/testing';
import { createHostInstaller } from '../installer';
import { smallWindowsBundle, windowsBuilds } from './testing';

/** A Windows host that fetches the bundle itself, through the proxy that it has. */

const signal = new AbortController().signal;
const bundle = smallWindowsBundle();
const URL_OF = `https://${TEST_TLS.host}/v1/koda-core.zip`;

/** Installs on a host whose way out answers like this. Gives what the desktop had to fetch. */
async function installs(serve: RequestListener) {
  const vendor = await startTlsUpstream(serve);
  const proxy = await startConnectProxy('tunnel', vendor.port);
  const folder = mkdtempSync(join(tmpdir(), 'koda-ca-'));
  writeFileSync(join(folder, 'ca.pem'), TEST_TLS.cert);
  const there = await fakeWindows('powershell', {
    env: { HTTPS_PROXY: proxy.url, SSL_CERT_FILE: join(folder, 'ca.pem'), NO_PROXY: '' },
  });
  onTestFinished(async () => {
    await there.close();
    await proxy.close();
    await vendor.close();
    rmSync(folder, { recursive: true });
  });
  const builds = windowsBuilds(bundle, { url: URL_OF });
  const installer = createHostInstaller({ builds, ids: createIdGenerator(new FakeClock()) });
  const host = { ...there.driver, target: 'win32-x64' as const };
  await installer.ensureCore(host, '1.2.3', { signal });
  expect(readdirSync(join(there.home, '.koda', 'core'))).toEqual(['1.2.3']);
  return { here: builds.downloads.length, paths: vendor.requests.map(({ path }) => path) };
}

describe.runIf(hasPowerShell)('the download of a Windows host', { timeout: 60_000 }, () => {
  it('comes from the release, also over another address of it', async () => {
    const got = await installs((request, response) => {
      if (request.url === '/v1/koda-core.zip')
        return void response.writeHead(302, { location: '/store/a?b=1' }).end();
      response.writeHead(200).end(bundle);
    });
    expect(got).toEqual({ here: 0, paths: ['/v1/koda-core.zip', '/store/a?b=1'] });
  });

  it.each<[string, RequestListener]>([
    [
      'leaves HTTPS',
      (_, response) => response.writeHead(302, { location: 'http://127.0.0.1:9/' }).end(),
    ],
    ['is not there', (_, response) => response.writeHead(404).end()],
    ['is the page of a portal', (_, response) => response.writeHead(200).end('<html>')],
    [
      'is larger than the bundle',
      (_, response) => response.writeHead(200).end(Buffer.concat([bundle, bundle])),
    ],
    ['goes round in circles', (_, response) => response.writeHead(302, { location: '/' }).end()],
    [
      'ends early',
      (_, response) => {
        response.writeHead(200, { 'content-length': bundle.length });
        response.write(bundle.subarray(0, 100), () => response.destroy());
      },
    ],
  ])('L24b AC 27: goes through this computer when it %s', async (_, serve) => {
    expect(await installs(serve)).toMatchObject({ here: 1 });
  });
});
