import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { give, installRow, optIn } from './m10-autonomy-fixture';
import { lie, mirrorPair } from './m10-mirror-fixture';

const TIME = { timeout: 90_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
interface Seen {
  installId: string;
  generationApplied: number;
  state: string;
}

describe.skipIf(process.platform === 'win32')('L24b §4.8: a host that always says no', TIME, () => {
  it('R5435: says "used up" to every name, and gets three others on a link', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    const count = (table: string) =>
      Number(h.t.db.prepare(`select count(*) from ${table}`).pluck().get());
    let asked = 0;
    lie(h, 'automations', 'reconcile', (answer: { observed: Seen[] }) => {
      asked += 1;
      return {
        ...answer,
        observed: answer.observed.map(({ installId, generationApplied }) => ({
          ...{ installId, generationApplied, state: 'tombstoned' },
        })),
      };
    });
    await h.t.client.automations.setEnabled({ id: id as never, enabled: false });
    await h.until(() => installRow(h, id)).toMatchObject({ last_error: 'host.install_stale' });
    /** Seconds in which nobody does anything. */
    const pass = async (seconds: number) => {
      for (let i = 0; i < seconds; i += 1) {
        h.t.clock.advance(1_000);
        h.p.host.clock.advance(1_000);
        await sleep(15);
      }
    };
    // The daily backup of the desktop would add an event.
    await h.t.client.settings.set({ key: 'backup.auto', value: false });
    await pass(10);
    const before = [asked, count('events'), count('host_installs')];
    expect(asked).toBeLessThan(20);
    await pass(150);
    expect([asked, count('events'), count('host_installs')]).toEqual(before);
  });
});
