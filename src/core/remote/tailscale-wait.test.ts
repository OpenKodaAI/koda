import { afterEach, beforeEach, expect, it } from 'vitest';
import { FakeClock } from '../kernel';
import { settleOnClock } from '../kernel/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { TailnetFront } from './ports';
import { problem, type TailscaleProblem } from './tailscale-cli';
import { serverRig } from './testing-server';

/** Remote access while the person is busy in Tailscale (L24 §4.1, R5904). */

let t: MigratedTestDb;
let rigs: Awaited<ReturnType<typeof serverRig>>[] = [];
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(async () => {
  for (const { remote } of rigs)
    if (t.clock instanceof FakeClock)
      await settleOnClock(t.clock, remote.shutdown(), { horizonMs: 1_000 });
  rigs = [];
  t.close();
});

const ORIGIN = 'https://desk.tail1234.ts.net:8443';
/** A Tailscale that lacks `why`, and counts who looks at it. */
function tailnet(why?: TailscaleProblem, more: { url?: string } = {}) {
  const fake = {
    why,
    /** Only the whole way finds it. */
    hidden: undefined as TailscaleProblem | undefined,
    origin: ORIGIN,
    there: true,
    ups: 0,
    looks: 0,
    downs: 0,
  };
  const front: TailnetFront = {
    up() {
      fake.ups += 1;
      const reason = fake.why ?? fake.hidden;
      return reason ? Promise.reject(problem(reason, more)) : Promise.resolve(fake.origin);
    },
    obstacle() {
      fake.looks += 1;
      return Promise.resolve(fake.why && problem(fake.why, more));
    },
    check: () => Promise.resolve(fake.there),
    down() {
      fake.downs += 1;
      return Promise.resolve();
    },
  };
  return Object.assign(fake, { front });
}
async function rig(fake: ReturnType<typeof tailnet>, values = {}) {
  const one = await serverRig(t, {
    values: { reach: 'tailscale', ...values },
    tailnet: fake.front,
  });
  rigs.push(one);
  const { remote } = one;
  const states: string[] = [];
  remote.onChanged(() => {
    const { state, error } = remote.status();
    const now = `${state} ${String(error?.params?.['reason'] ?? '')}`.trim();
    if (states.at(-1) !== now) states.push(now);
  });
  /** Time goes on, and the look that was due is over. */
  const after = async (ms: number) => {
    t.clock.advance(ms);
    await remote.settled();
  };
  return { ...one, states, after };
}

it('stays on while something is missing in Tailscale, and listens as soon as it is there', async () => {
  const url = 'https://login.tailscale.com/f/serve?node=n1';
  const fake = tailnet('signed_out', { url });
  const { remote, values, states, after } = await rig(fake);
  await remote.enable('local-desktop');
  expect(values.enabled).toBe(true);
  expect(remote.status()).toMatchObject({
    enabled: true,
    state: 'error',
    urls: [],
    error: { key: 'remote.tailscale_unavailable', params: { reason: 'signed_out' } },
  });
  states.length = 0;
  for (let look = 0; look < 5; look += 1) await after(5_000);
  // Nothing blinks while nothing is new, and nothing is changed in Tailscale.
  expect(states).toEqual([]);
  expect([fake.looks, fake.ups]).toEqual([5, 1]);
  fake.why = 'https_disabled';
  await after(5_000);
  expect(remote.status().error?.params).toEqual({ reason: 'https_disabled', url });
  fake.why = undefined;
  await after(5_000);
  expect(states).toEqual(['error https_disabled', 'starting', 'listening']);
  expect(remote.status()).toMatchObject({ state: 'listening', urls: [ORIGIN] });
  // What a phone needs for its notifications is there too, although nobody pressed a button.
  await expect.poll(() => remote.status().vapidPublicKey).toBeDefined();
  // The code leads to the port of the tailnet, and not to the one of this computer.
  const { url: code } = remote.startPairing({ scopes: ['read'] }, 'local-desktop');
  expect(code.startsWith(`${ORIGIN}/pair#`)).toBe(true);
  await after(60_000);
  expect(fake.ups).toBe(2);
});

it('looks less often after ten minutes, and again soon when somebody asks', async () => {
  const fake = tailnet('missing');
  const { remote, after } = await rig(fake);
  await remote.enable('local-desktop');
  for (let look = 0; look < 120; look += 1) await after(5_000);
  expect(fake.looks).toBe(120);
  await after(5_000);
  expect(fake.looks).toBe(120);
  await after(55_000);
  expect(fake.looks).toBe(121);
  await remote.enable('local-desktop');
  await after(5_000);
  expect(fake.looks).toBe(122);
});

it('tries the whole way each minute when only that shows what is wrong', async () => {
  const fake = tailnet();
  fake.hidden = 'in_use';
  const { remote, after } = await rig(fake);
  await remote.enable('local-desktop');
  await after(5_000);
  expect(fake.ups).toBe(1);
  await after(55_000);
  expect(fake.ups).toBe(2);
  expect(remote.status().error?.params).toEqual({ reason: 'in_use' });
  fake.hidden = undefined;
  await after(60_000);
  expect(remote.status().state).toBe('listening');
});

it('stops looking when it is turned off, and never opens again what Funnel made public', async () => {
  const fake = tailnet('stopped');
  const { remote, after } = await rig(fake);
  await remote.enable('local-desktop');
  await remote.disable('local-desktop');
  fake.why = undefined;
  await after(600_000);
  expect([fake.looks, remote.status().state]).toEqual([0, 'off']);
  fake.why = 'funnel';
  await remote.enable('local-desktop');
  fake.why = undefined;
  await after(600_000);
  expect([fake.looks, remote.status().state]).toEqual([0, 'error']);
});

it('opens again under its new name when the old one is gone', async () => {
  const fake = tailnet();
  const { remote, states } = await rig(fake);
  await remote.enable('local-desktop');
  states.length = 0;
  await remote.networkChanged();
  expect(states).not.toContain('starting');
  fake.there = false;
  fake.origin = 'https://laptop.tail1234.ts.net';
  await remote.networkChanged();
  expect(states).toContain('starting');
  expect(remote.status()).toMatchObject({ state: 'listening', urls: [fake.origin] });
});

it('takes Tailscale as the new way although something is missing there', async () => {
  const fake = tailnet('starting');
  const { remote, values, after } = await rig(fake, { reach: 'local' });
  await remote.enable('local-desktop');
  await remote.configure({ reach: 'tailscale' }, 'local-desktop');
  expect(values).toMatchObject({ enabled: true, reach: 'tailscale' });
  expect(remote.status()).toMatchObject({ reach: 'tailscale', state: 'error' });
  fake.why = undefined;
  await after(5_000);
  expect(remote.status().urls).toEqual([ORIGIN]);
});

it('takes a mapping away that a Core before this one left, when Tailscale is not the way any more', async () => {
  const fake = tailnet();
  const { remote } = await rig(fake, { reach: 'local' });
  await remote.start();
  expect([fake.downs, fake.ups]).toEqual([1, 0]);
  const other = tailnet();
  const waiting = await rig(other, { enabled: true });
  await waiting.remote.start();
  expect([other.downs, other.ups]).toEqual([0, 1]);
});
