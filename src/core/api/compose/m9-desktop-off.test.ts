import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fakeHostBridge } from '../testing';
import { POLL, sessionCores, started, type SessionCore } from './m9-session-fixture';

/** No session has the screen without the keys that stop it (L23 §5.7). */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);
const env = { ...process.env };
beforeEach(() => {
  process.env['DISPLAY'] = ':0';
  delete process.env['WAYLAND_DISPLAY'];
  delete process.env['XDG_SESSION_TYPE'];
});
afterEach(() => void (process.env = { ...env }));

const KEYS = 'stop-computer-use';

/** A Core with main. `order` has what happened to the stop keys and to the sign. */
async function mainCore() {
  const order: string[] = [];
  const taken = new Set<string>();
  const t = await sessionCore({
    screen: 'main',
    ports: {
      hostBridge: fakeHostBridge({
        'vault.anchorRead': () => ({ unsupported: true }),
        'os.globalShortcut.register': ({ id, accelerator }) => {
          if (id === KEYS) order.push('keys held');
          return { ok: !taken.has(accelerator) };
        },
        'os.globalShortcut.unregister': ({ id }) => {
          if (id === KEYS) order.push('keys free');
          return { ok: true };
        },
      }),
    },
  });
  const { answer } = t.desk.facts;
  t.desk.facts.answer = (method, params) => {
    if (method === 'computer.indicator.hide') order.push('sign hidden');
    return answer?.(method, params);
  };
  const ready = async () => (await t.client.computer.status({})).desktop.hotkeyRegistered;
  await vi.waitFor(async () => expect(await ready()).toBe(true), POLL);
  const [actor] = await t.runs(1);
  if (!actor) throw new Error('no run');
  return { ...t, order, taken, actor };
}
const ended = (t: SessionCore, id: string) =>
  t.drive(
    vi.waitFor(
      () =>
        expect(t.computer.sessions.get(id)).toMatchObject({
          state: 'ended',
          endReason: 'stopped_by_user',
        }),
      POLL,
    ),
  );

describe('a session of the desktop and the keys that stop it', { timeout: 60_000 }, () => {
  it('L23 §5.7: ends when desktop use is turned off, before the keys are free', async () => {
    const t = await mainCore();
    const { id } = await started(t, t.actor);
    await t.client.settings.set({ key: 'computer.desktop.enabled', value: false });
    await ended(t, id);
    await vi.waitFor(() => expect(t.order.at(-1)).toBe('keys free'), POLL);
    expect(t.order).toEqual(['keys held', 'sign hidden', 'keys free']);
    expect(t.computer.controlling()).toBe(false);
  });

  it('L23 §5.7: ends while its question waits when desktop use is turned off', async () => {
    const t = await mainCore();
    const opening = t.desktop(t.actor).catch((error: unknown) => error);
    await t.question();
    await t.client.settings.set({ key: 'computer.desktop.enabled', value: false });
    expect(await t.drive(opening)).toMatchObject({ code: 'computer.ended' });
    await vi.waitFor(() => expect(t.order.at(-1)).toBe('keys free'), POLL);
    expect(t.computer.sessions.live()).toEqual([]);
  });

  it('L23 §5.7: does not start when desktop use was turned off during its checks', async () => {
    const t = await mainCore();
    const { answer } = t.desk.facts;
    let off: Promise<unknown> | undefined;
    t.desk.facts.answer = (method, params) => {
      if (method === 'computer.displays')
        off ??= t.client.settings.set({ key: 'computer.desktop.enabled', value: false });
      return method === 'computer.displays'
        ? off?.then(() => ({ displays: t.desk.facts.displays }))
        : answer?.(method, params);
    };
    await expect(t.drive(t.desktop(t.actor))).rejects.toMatchObject({ code: 'computer.disabled' });
    expect(t.desk.named('computer.indicator.show')).toEqual([]);
  });

  it('L23 §5.7: lives on with other keys, and ends when the system refuses them', async () => {
    const t = await mainCore();
    const { id } = await started(t, t.actor);
    const setKeys = (key: string) =>
      t.client.settings.setShortcut({ id: KEYS, keys: ['ctrl', 'alt', 'shift', key] });
    await setKeys('X');
    await vi.waitFor(() => expect(t.order).toEqual(['keys held', 'keys free', 'keys held']), POLL);
    expect(t.computer.sessions.get(id)?.state).toBe('active');
    t.taken.add('Control+Alt+Shift+Y');
    await setKeys('Y');
    await ended(t, id);
  });
});
