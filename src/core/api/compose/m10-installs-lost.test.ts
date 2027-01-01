import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { firedBy, give, HOUR, installRow, optIn, runsHere, together } from './m10-autonomy-fixture';
import { mirrorPair } from './m10-mirror-fixture';

/** A host that does not know any more what it was given (L18 §6, L24b §5.28 step 1). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')('a host that lost an automation', TIME, () => {
  it('gets it again from here and goes on after the last hour, and the person is told', async () => {
    const h = await pair();
    await optIn(h);
    const older = join(h.p.home, 'older.db');
    h.host.prepare('vacuum into ?').run(older);
    const { id } = await give(h);
    await together(h, 2 * HOUR);
    await h
      .until(() => runsHere(h, id).map(({ status }) => status))
      .toEqual(['success', 'success']);

    // The host was put back to a day before it had the automation.
    h.p.kill();
    await h.until(() => h.p.link().state).not.toBe('linked');
    await h.away();
    const db = join(h.p.space, 'data/koda.db');
    for (const more of ['', '-wal', '-shm']) rmSync(`${db}${more}`, { force: true });
    copyFileSync(older, db);
    await h.back();
    await h
      .until(() => installRow(h, id))
      .toMatchObject({ state: 'installed', desired: 'installed', last_error: null });
    expect(firedBy(h, id)).toEqual([]);

    await together(h, HOUR);
    await h.until(() => firedBy(h, id)).toMatchObject([{ status: 'success' }]);
    await h
      .until(() => runsHere(h, id).map(({ status, origin }) => [status, origin]))
      .toEqual(Array.from({ length: 3 }, () => ['success', 'host']));
    const { items } = await h.t.client.inbox.list({ filter: 'all' });
    expect(items.map(({ title }) => title)).toContainEqual(
      expect.objectContaining({ key: 'inbox.host_install_lost' }),
    );
  });
});
