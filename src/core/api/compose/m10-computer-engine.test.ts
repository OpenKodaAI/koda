import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { pinnedRevision } from '../../computer';
import { tempDir } from '../../kernel/testing';
import { calls, homeOf } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** Where the browser of a host comes from (L23 §5.11). The pin itself: `browser/install.test.ts`. */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

/** What the bundle of a host has: a pin for its own system, and one for another. */
function bundle(): string {
  const { path, cleanup } = tempDir('koda-bundle-');
  onTestFinished(cleanup);
  const pin = (host: string) => ({
    ...{
      revision: pinnedRevision(),
      url: `https://${host}/chrome.zip`,
      size: 100,
      sha256: 'a'.repeat(64),
    },
    mirrorUrl: `https://mirror.${host}/chrome.zip`,
  });
  const browserBuilds = {
    [`${process.platform}-${process.arch}`]: pin('browser.example'),
    [`win32-${process.arch === 'x64' ? 'arm64' : 'x64'}`]: pin('other.example'),
  };
  mkdirSync(join(path, 'resources'));
  writeFileSync(join(path, 'build-manifest.json'), JSON.stringify({ browserBuilds }));
  return path;
}

it.skipIf(process.platform === 'win32')(
  'L23 §5.11: a host fetches its own browser, with the pin for its system, when an agent opens a page',
  async () => {
    const asked = { here: [] as string[], there: [] as string[] };
    const dialer = (list: string[]) => ({
      connect(host: string) {
        list.push(host);
        return Promise.reject(new Error('no network in a test'));
      },
    });
    const resourcesDir = bundle();
    const h = await pair({
      full: true,
      desktop: { egressDialer: dialer(asked.here) },
      host: { ports: { resourcesDir }, overrides: { egressDialer: dialer(asked.there) } },
    });
    // Nothing is fetched before somebody needs it.
    expect(asked.there).toEqual([]);
    await h.load([calls(['browser_open', { url: 'https://example.com/' }]), said('Done')]);
    const { runId } = await homeOf(h).starts();
    // It asks again after 2, 8 and 30 seconds, and in turn the release of Koda.
    const over = () => {
      for (const { clock } of [h.p.host, h.t]) clock.advance(250);
      return h.run(runId)?.status;
    };
    await expect.poll(over, { timeout: 30_000, interval: 10 }).toBe('completed');
    expect(homeOf(h).results(runId)[0]).toMatchObject({ code: 'computer.install_failed' });
    expect(new Set(asked.there)).toEqual(new Set(['browser.example', 'mirror.browser.example']));
    expect(asked.here).toEqual([]);
    for (const data of [join(h.p.space, 'data'), dirname(h.t.db.name)])
      expect(
        existsSync(join(data, 'ms-playwright')) ? readdirSync(join(data, 'ms-playwright')) : [],
      ).toEqual([]);
  },
);
