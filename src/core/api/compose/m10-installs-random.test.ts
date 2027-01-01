import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { seededRandom } from '../../kernel';
import {
  automation,
  firedBy,
  HOUR,
  installRow,
  optIn,
  type Pair,
  runsHere,
  together,
} from './m10-autonomy-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/**
 * Who fires an automation, whatever a person does with it while the host comes and goes (L24b §4.8,
 * L18 §5.13.3). Each order of the steps comes from one number, so a failure can be run again.
 */

const TIME = { timeout: 120_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const START = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;
const STEPS = 14;
/** Three that once found a defect. `KODA_RANDOM_ORDERS=24` runs the first 24. */
const MORE = Number(process.env['KODA_RANDOM_ORDERS'] ?? 0);
const ORDERS = MORE > 0 ? Array.from({ length: MORE }, (_, n) => n + 1) : [3, 8, 9];

type Step = 'cut' | 'link' | 'hour' | 'install' | 'uninstall' | 'pause' | 'resume' | 'take over';
const OFTEN: readonly Step[] = [
  ...(['hour', 'hour', 'hour', 'hour', 'cut', 'link', 'link'] as const),
  ...(['install', 'install', 'uninstall', 'pause', 'resume', 'take over'] as const),
];

async function play(h: Pair, seed: number) {
  const random = seededRandom(seed);
  const pick = () => OFTEN[Math.floor(random() * OFTEN.length)]!;
  const { automations, hosts } = h.t.client;
  const id = (await automation(h)) as never;
  const done: string[] = [];
  /** Hours in which both sides may fire, those that nobody has to, and those that nobody may. */
  const [twice, free, quiet] = [new Set<string>(), new Set<string>(), new Set<string>()];
  const fired = new Map<string, { key: string; origin: string }>();
  let away = false;
  let hours = 0;
  let paused = false;
  const owed = () => installRow(h, id)?.['owed_at'] ?? null;
  /** An hour that is an instant ends the link, and the next try has its time. */
  const linked = <T>(ask: () => T) =>
    h.until(() => {
      if (h.p.link().state !== 'linked')
        for (const { clock } of [h.t, h.p.host]) clock.advance(5_000);
      return ask();
    });
  const isForced = () => installRow(h, id)?.['forced_at'] != null;
  /** One side has it for sure. Between two of these an hour is made up or left out (§5.2). */
  const isSettled = () => {
    const install = installRow(h, id);
    return install === undefined || install['state'] === 'installed';
  };
  const keyOf = (hour: number) => `s:${(START + hour * HOUR).toString()}`;
  function look() {
    const rows = [
      ...firedBy(h, id).map((row) => ({ ...row, origin: 'host' })),
      ...runsHere(h, id),
    ] as Record<'run_id' | 'occurrence_key' | 'origin', string | null>[];
    for (const { run_id: runId, occurrence_key: key, origin } of rows)
      if (runId !== null) fired.set(runId, { key: String(key), origin: String(origin) });
  }
  async function step(next: Step): Promise<boolean> {
    const install = installRow(h, id);
    const on = install !== undefined && install['desired'] !== 'removed';
    switch (next) {
      case 'cut':
        if (away) return false;
        await h.away();
        away = true;
        return true;
      case 'link':
        if (!away) return false;
        await h.back();
        away = false;
        return true;
      case 'hour':
        hours += 1;
        if (isForced()) twice.add(keyOf(hours));
        if (paused || !isSettled()) free.add(keyOf(hours));
        if (paused && isSettled()) quiet.add(keyOf(hours));
        await together(h, START + hours * HOUR + MINUTE - h.t.clock.now());
        return true;
      case 'install':
        // What is paused, or still owes a removal, is refused.
        if (install !== undefined || paused) return false;
        await automations.installOnHost({ id, hostId: h.p.id });
        return true;
      case 'uninstall':
        if (!on) return false;
        await automations.uninstallFromHost({ id });
        return true;
      case 'pause':
      case 'resume':
        if (paused === (next === 'pause')) return false;
        paused = next === 'pause';
        // The other side may fire once more before it hears of it, or not.
        free.add(keyOf(hours + 1));
        await automations.setEnabled({ id, enabled: !paused });
        return true;
      case 'take over':
        // What the host gave back is here already, although some of its runs may not be.
        if (install === undefined || install['state'] === 'desktop') return false;
        // Nobody asks the host how far it came, so an hour that it just had may be lost.
        free.add(keyOf(hours)).add(keyOf(hours + 1));
        await hosts.takeOverAutomation({ automationId: id, ack: true });
        return true;
    }
  }
  /** Nothing goes on when the next step comes: an hour here is an instant for a run. */
  const busy = () =>
    [...runsHere(h, id), ...firedBy(h, id)].filter(
      ({ status }) => status === 'running' || status === 'queued',
    );
  /** The history here has what both did. */
  const missing = () => {
    look();
    const here = new Set(runsHere(h, id).map((row) => row['run_id']));
    return [...fired.keys()].filter((runId) => !here.has(runId));
  };
  while (done.length < STEPS) {
    const next = pick();
    if (!(await step(next))) continue;
    done.push(next);
    await h.until(busy).toEqual([]);
    // The host mostly has the newest order before the next hour, but not always.
    if (!away && random() < 0.7) await linked(owed).toBeNull();
    look();
  }
  if (away) await h.back();
  await linked(owed).toBeNull();
  await linked(missing).toEqual([]);
  return { id, done, fired, twice, free, quiet, hours, keyOf };
}

describe.skipIf(process.platform === 'win32')('an automation in any order of steps', TIME, () => {
  it.each(ORDERS)('is fired once for each hour, by one side (%i)', async (seed) => {
    const h = await pair();
    await optIn(h);
    await h.load(Array.from({ length: 40 }, () => said('Quiet')));
    const { id, done, fired, twice, free, quiet, hours, keyOf } = await play(h, seed);
    const story = done.join(', ');
    const all = [...fired.values()];
    const counts = Array.from({ length: hours }, (_, hour) => {
      const key = keyOf(hour + 1);
      const by = all.filter((one) => one.key === key).map(({ origin }) => origin);
      const most = quiet.has(key) ? 0 : twice.has(key) ? 2 : 1;
      const least = free.has(key) ? 0 : 1;
      return by.length >= least && by.length <= most && new Set(by).size === by.length
        ? 'fine'
        : `${key} by ${by.join(' and ') || 'nobody'}`;
    });
    expect(counts, story).toEqual(Array.from({ length: hours }, () => 'fine'));
    // All of them are in the history of this computer, and a second one is marked.
    const here = runsHere(h, id).filter(({ status }) => status !== 'skipped');
    const seen = new Set<string>();
    const unmarked = here.filter(({ occurrence_key: key, dup_of_run_id: dup }) => {
      if (dup !== null) return false;
      const again = seen.has(String(key));
      seen.add(String(key));
      return again;
    });
    expect(unmarked, story).toEqual([]);
  });
});
