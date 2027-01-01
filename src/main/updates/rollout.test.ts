import { readFileSync, rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { rollOut, signAgain } from '../../../scripts/release/rollout';
import type { TestKey } from '../../../test/fixtures/release/key';
import { DAY, published } from '../../../test/fixtures/release/published';
import { feedUrl } from './names';
import { KEY, PAGE, setup } from './updates.test-support';

/** The feeds of `rollout.yml`, asked for by the updater that people have. */
const key: TestKey = {
  ...{ by: 'node:crypto', publicKey: KEY.publicKey, secret: '', password: '' },
  sign: (file, comment) => KEY.sign(readFileSync(file), comment),
};
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe('an installed Koda during a rollout', () => {
  const linux = { platform: 'linux', arch: 'x64' } as const;
  /** A `deb`, which tells about a version and installs nothing, with a group of its own. */
  async function installed(hub: ReturnType<typeof published>, bucket: number) {
    const app = await setup({ bucket, manifest: { updateMode: 'notify' } });
    folders.push(app.dir);
    const url = feedUrl(PAGE, 'stable', linux);
    const serve = (feed: Buffer, signature: Buffer) => {
      app.web.put(url, feed);
      app.web.put(`${url}.minisig`, signature);
    };
    const now = () =>
      ['latest-linux.yml', 'latest-linux.yml.minisig'].map((name) =>
        hub.releases.read('v1.5.0', name),
      ) as [Buffer, Buffer];
    return {
      now,
      async asks(at = hub.input().now, answer = now()) {
        app.clock.setWall(at);
        serve(...answer);
        const state = await app.updates.check().catch((error: unknown) => error);
        return state instanceof KodaError ? state.code : app.updates.view();
      },
    };
  }

  it('L29 AC 23: group 50 gets nothing at 10, the version at 100, and nobody gets it at 0', async () => {
    const hub = published(key, ['1.5.0']);
    folders.push(hub.folder);
    const [middle, first] = [await installed(hub, 50), await installed(hub, 0)];
    hub.pass(DAY);
    rollOut(hub.input(), '1.5.0', 10);
    const tenth = middle.now();
    expect(await middle.asks()).toMatchObject({ state: 'up-to-date' });
    expect(await first.asks()).toMatchObject({ state: 'available', version: '1.5.0' });
    hub.pass(2 * DAY);
    rollOut(hub.input(), '1.5.0', 100);
    expect(await middle.asks()).toMatchObject({ state: 'available', version: '1.5.0' });
    hub.pass(DAY);
    rollOut(hub.input(), '1.5.0', 0);
    for (const app of [middle, first, await installed(hub, 0)])
      expect(await app.asks()).toMatchObject({ state: 'up-to-date' });
    // Somebody serves the feed from before the stop.
    for (const app of [middle, first])
      expect(await app.asks(undefined, tenth)).toBe('update.verify_failed');
    // Nobody signed for 46 days.
    expect(await first.asks(hub.input().now + 46 * DAY)).toMatchObject({ stale: true });
    hub.pass(47 * DAY);
    signAgain(hub.input());
    expect(await first.asks()).not.toHaveProperty('stale');
  });
});
