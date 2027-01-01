import { afterAll, afterEach, describe, expect, it, onTestFinished } from 'vitest';
import * as z from 'zod';
import {
  option,
  removeDriver,
  script,
  waylandDesktop,
  type WaylandDesktop,
} from '../../../../test/fixtures/wayland-desktop';
import type { Display } from '@koda/contracts/computer-bridge';
import { createDesktopHost, type ActionStep, type DriverPort } from '../../computer';
import { realClock } from '../../kernel';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fakeHostBridge } from '../testing';
import { sessionCores, started } from './m9-session-fixture';

const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);
const env = { ...process.env };
afterEach(() => void (process.env = { ...env }));
afterAll(removeDriver);

/** 1920 x 1080 at 1.25, as GNOME gives it: the portal counts 1536 x 864. */
const LAPTOP: Display = {
  id: '1',
  label: 'Built-in',
  primary: true,
  x: 0,
  y: 0,
  widthPx: 1920,
  heightPx: 1080,
  scale: 1.25,
};

/** A Core with main's half: real driver process, real bus, everything else as told. */
async function waylandCore(told: Parameters<typeof waylandDesktop>[0], displays = [LAPTOP]) {
  const desk: WaylandDesktop = await waylandDesktop(told);
  process.env['XDG_SESSION_TYPE'] = 'wayland';
  delete process.env['WAYLAND_DISPLAY'];
  const host = createDesktopHost({ clock: realClock });
  desk.onPort((epoch, port) => host.inbox.driverPort(epoch, port as unknown as DriverPort));
  const answers = { confirm: false, displays };
  const confirms: unknown[] = [];
  const bridge = fakeHostBridge({
    'vault.anchorRead': () => ({ unsupported: true }),
    'computer.permissions': () => ({ screen: 'unsupported', accessibility: 'unsupported' }),
    'os.globalShortcut.register': () => ({ ok: true }),
    'os.globalShortcut.unregister': () => ({ ok: true }),
    'os.idleTime': () => ({ seconds: 100_000 }),
    'computer.wasInjected': () => ({ injected: false }),
    'computer.indicator.show': () => ({ ok: true }),
    'computer.indicator.update': () => ({ ok: true }),
    'computer.indicator.hide': async () => {
      await desk.drivers.retire();
      return { ok: true };
    },
    'computer.approvalPanel.show': () => ({ ok: true }),
    'computer.approvalPanel.update': () => ({ ok: true }),
    'computer.approvalPanel.hide': () => ({ ok: true }),
    'computer.capture': ({ size }) => ({
      bitmap: new Uint8Array(size.widthPx * size.heightPx * 4).fill(127),
      ...size,
    }),
    'computer.displays': () => ({ displays: answers.displays }),
    'computer.startDriver': async () => ({ driverEpoch: await desk.drivers.start() }),
    'computer.selfTest': async () => {
      const works = await desk.drivers.selfTest();
      if (works) return { ok: true as const };
      const reason = works === null ? 'driver_unavailable' : 'input_dropped';
      return { ok: false as const, reason };
    },
    'os.confirm': (params) => {
      confirms.push(params);
      return { confirmed: answers.confirm };
    },
  });
  onTestFinished(desk.stop);
  const t = await sessionCore({ screen: false, ports: { desktop: host, hostBridge: bridge } });
  const platform = async () => (await t.client.computer.status({})).desktop;
  return { ...t, wayland: desk, bridge, answers, confirms, platform };
}
type WaylandCore = Awaited<ReturnType<typeof waylandCore>>;

const Tools = z.array(z.looseObject({ name: z.string() }));
const callsOf = (method: string, { bridge }: WaylandCore) =>
  bridge.calls.filter((call) => call.method === method);

async function oneRun(t: WaylandCore) {
  const [actor] = await t.runs(1);
  if (!actor) throw new Error('no run');
  return actor;
}

/** The middle of the screen, through the picture that the model saw. */
const click = {
  class: 'pointer' as const,
  name: 'click',
  params: {},
  run: async (step: ActionStep) => {
    const { widthPx, heightPx } = await step.picture();
    await step.input.click(step.point({ x: widthPx / 2, y: heightPx / 2 }), 'left', 1);
  },
};
const tokenRow = (t: WaylandCore) =>
  t.row<{ id: string; ciphertext: Buffer }>(
    "SELECT id, ciphertext FROM secrets WHERE owner_kind = 'computer' AND kind = 'token'",
  );
const portalFound = (t: WaylandCore) =>
  expect.poll(async () => (await t.platform()).platformSupport).toBe('wayland-portal');

// The session bus is a program of Linux.
describe.runIf(process.platform === 'linux')('desktop use on Wayland', () => {
  it('L23 AC 15: a click goes through the portal at its place, and the token goes to the vault', async () => {
    const t = await waylandCore(script());
    await portalFound(t);
    const actor = await oneRun(t);
    const { id } = await started(t, actor);
    const { portal } = t.wayland;
    expect(portal?.named('SelectDevices')).toHaveLength(1);
    expect(portal?.named('Start')).toHaveLength(1);
    expect(option(portal?.named('SelectDevices')[0]?.body[1], 'restore_token')).toBeUndefined();

    await t.drive(t.computer.sessions.act(id, click));
    // Pixel 960 of 1920 is place 768 of 1536.
    const [motion, ...buttons] = portal?.events ?? [];
    expect(motion?.slice(0, 2)).toEqual(['PointerMotionAbsolute', 42]);
    expect(Math.abs(Number(motion?.[2]) - 768)).toBeLessThan(1);
    expect(Math.abs(Number(motion?.[3]) - 432)).toBeLessThan(1);
    expect(buttons).toEqual([
      ['PointerButton', 272, 1],
      ['PointerButton', 272, 0],
    ]);

    const row = tokenRow(t);
    const { items } = await t.client.secrets.list({});
    expect(items.find((item) => item.id === row?.id)).toMatchObject({
      kind: 'token',
      revealable: false,
      hint: null,
    });

    // The next session starts with it, and its new one takes the same place.
    await t.drive(t.computer.sessions.end(id, 'completed'));
    if (portal) portal.told.token = 'token-3';
    const again = await started(t, actor);
    expect(option(portal?.named('SelectDevices')[1]?.body[1], 'restore_token')).toBe('token-2');
    expect(tokenRow(t)?.id).toBe(row?.id);
    expect(tokenRow(t)?.ciphertext).not.toEqual(row?.ciphertext);
    await t.drive(t.computer.sessions.end(again.id, 'completed'));
    // The driver prints nothing, and no event has the token.
    expect(t.wayland.said.join('')).not.toMatch(/token-/);
    const events = t.core.db.conn.prepare('SELECT payload FROM session_events').pluck().all();
    expect(JSON.stringify(events)).not.toMatch(/token-[23]/);
  }, 60_000);

  it('L23 AC 15: without a portal desktop use is not there, and `uinput` is a choice of the person', async () => {
    const t = await waylandCore(null);
    await expect.poll(async () => (await t.platform()).platformSupport).toBe('wayland-no-portal');
    const run = await oneRun(t);
    await expect(t.desktop(run)).rejects.toMatchObject({ code: 'computer.unsupported' });
    // Not a try with another way in.
    expect(callsOf('computer.startDriver', t)).toEqual([]);
    const offered = async () => {
      const row = t.row<{ id: string }>('SELECT provider_connection_id AS id FROM runs');
      const connectionId = row?.id ?? '';
      const { calls } = await t.client.test.fakeModel.calls({ connectionId });
      return calls.map(({ tools }) => Tools.parse(tools).some(({ name }) => name === 'computer'));
    };
    await expect.poll(offered).toEqual([false]);
    t.answers.confirm = true;
    await t.client.settings.set({ key: 'computer.desktop.uinputOptIn', value: true });
    await t.client.runs.stop({ runId: run.runId });
    const { conversationId } = run;
    await t.client.sessions.send({ conversationId, text: 'go', uploadIds: [], delivery: 'queue' });
    await expect.poll(offered, { timeout: 15_000 }).toEqual([false, true]);
  }, 60_000);

  it('L23 §5.4: `uinput` does not take the place of a portal that gives no answer', async () => {
    const t = await waylandCore(script({ propertyError: 'org.freedesktop.DBus.Error.NoReply' }));
    t.answers.confirm = true;
    await t.client.settings.set({ key: 'computer.desktop.uinputOptIn', value: true });
    const unknown = { platformSupport: 'wayland-portal' };
    const asked = { accessibility: 'not-determined' };
    expect(await t.platform()).toMatchObject({ ...unknown, permissions: asked });
    const run = await oneRun(t);
    await expect(t.desktop(run)).rejects.toMatchObject({ code: 'computer.driver_failed' });
    expect(callsOf('computer.startDriver', t)).toEqual([]);
    expect((await t.client.computer.sessions.list({})).items).toEqual([]);
    // The portal is up now. The start asks it by itself.
    if (t.wayland.portal) t.wayland.portal.told.propertyError = undefined;
    await started(t, run);
    expect(t.wayland.portal?.named('Start')).toHaveLength(1);
    expect((await t.platform()).permissions.accessibility).toBe('unsupported');
  }, 60_000);

  it('L23 AC 40: the opt-in to `uinput` is stored after the person read what it means', async () => {
    const t = await waylandCore(null);
    const key = 'computer.desktop.uinputOptIn' as const;
    const stored = () =>
      t.row<{ n: number }>('SELECT count(*) n FROM settings WHERE key = ?', key)?.n;
    await expect(t.client.settings.set({ key, value: true })).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
    expect(t.confirms).toEqual([
      {
        titleKey: 'computer.desktop.uinput_title',
        detailKey: 'computer.desktop.uinput_warning',
      },
    ]);
    expect(stored()).toBe(0);
    t.answers.confirm = true;
    await t.client.settings.set({ key, value: true });
    expect(stored()).toBe(1);
    expect(t.confirms).toHaveLength(2);
    // Off needs no question, and neither does what is already on.
    await t.client.settings.set({ key, value: true });
    await t.client.settings.set({ key, value: false });
    expect(t.confirms).toHaveLength(2);
  }, 60_000);

  it('says that the permission is missing when the person refuses, and keeps no token', async () => {
    const t = await waylandCore(script({ code: { Start: 1 } }));
    await portalFound(t);
    await expect(started(t, await oneRun(t))).rejects.toMatchObject({
      code: 'computer.permission_missing',
    });
    expect(tokenRow(t)).toBeUndefined();
    expect(t.computer.sessions.live()).toEqual([]);
  }, 60_000);

  it('ends the session when the person takes the screen back in the desktop', async () => {
    const t = await waylandCore(script());
    await portalFound(t);
    const { id } = await started(t, await oneRun(t));
    t.wayland.portal?.endSession();
    await expect.poll(() => t.computer.sessions.get(id)?.state, { timeout: 10_000 }).toBe('ended');
    await expect(t.computer.sessions.act(id, click)).rejects.toMatchObject({
      code: 'computer.ended',
    });
    expect(t.wayland.portal?.events).toEqual([]);
  }, 60_000);

  it('L23 §6: a person who ends the sharing three times can still start desktop use', async () => {
    const t = await waylandCore(script());
    await portalFound(t);
    const run = await oneRun(t);
    for (let n = 0; n < 3; n += 1) {
      const { id } = await started(t, run);
      t.wayland.portal?.endSession();
      await expect
        .poll(() => t.computer.sessions.get(id)?.state, { timeout: 10_000 })
        .toBe('ended');
    }
    expect((await t.platform()).needsRelaunch).toBe(false);
    expect((await started(t, run)).state).toBe('active');
  }, 60_000);
});
