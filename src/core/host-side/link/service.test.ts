import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createLinkState } from './state';
import { desktopAt, HOST_META, hostEnd, type HostEndRig } from './testing';

let h: MigratedTestDb;
let host: HostEndRig;
const desktops: { ws: WebSocket }[] = [];
beforeEach(async () => {
  h = migratedTestDb();
  host = await hostEnd(h);
});
afterEach(() => {
  for (const { ws } of desktops.splice(0)) ws.terminate();
  host.close();
  h.close();
});
async function desktop(
  ...args: Parameters<typeof desktopAt> extends [number, ...infer R] ? R : never
) {
  const made = await desktopAt(host.port, ...args);
  desktops.push(made);
  return made;
}

describe("the host's end of the link", () => {
  it('L24b §5.14: a proof makes the desktop known, and a pong keeps it', async () => {
    const { call, hello } = await desktop();
    expect((await call.system.v1.version({})).contractVersion).toBe('0.11.0');
    expect(await hello()).toMatchObject({
      dataDirId: 'data-dir-1',
      changeSeqHead: 7,
      vault: 'none',
    });
    expect(host.state.get('maxOfflineMs')).toBe(1_000);
    expect(host.state.get('lastLinkedAt')).toBe(1_000_000);

    host.clock.advance(15_000);
    await vi.waitFor(() => expect(host.state.get('lastDesktopAt')).toBe(1_015_000));
    expect(host.state.get('lastLinkedAt')).toBe(1_015_000);
  });

  it('L24b AC 88: a local program that only begins changes nothing and is closed', async () => {
    const liar = new WebSocket(`ws://127.0.0.1:${host.port}`);
    desktops.push({ ws: liar });
    await new Promise((resolve) => liar.once('open', resolve));
    const closed = new Promise<number>((resolve) => liar.once('close', resolve));
    const answered = new Promise((resolve) => liar.once('message', resolve));
    const meta = { ...HOST_META, contractMajor: 99 };
    liar.send(JSON.stringify({ v: 1, role: 'client', nonceC: 'A'.repeat(43), meta }));
    await answered;

    // The real desktop is not kept out by it.
    const real = await desktop();
    expect(await real.hello()).toMatchObject({ quiesced: false });
    expect(host.state.quiesced()).toBe(false);

    host.clock.advance(5_000);
    expect(await closed).toBe(4401);
    expect(host.calls).toEqual([]);
  });

  it.each([
    ['another contract', { ...HOST_META, contractMajor: 12 }],
    ['an older database', { ...HOST_META, schemaVersion: '20260101000000_older' }],
  ])('L24b §5.22: a real desktop with %s quiesces the host', async (_, meta) => {
    const { call } = await desktop(meta);
    await call.system.v1.version({});
    expect(host.state.quiesced()).toBe(true);
  });

  it('L24b AC 37: a second desktop is refused while the first one answers', async () => {
    const first = await desktop();
    await first.hello();
    const second = await desktop();
    await expect(second.call.system.v1.version({})).rejects.toMatchObject({ code: 'host.offline' });
    expect(await second.channel.closed).toBe(4409);
    expect(await first.hello()).toMatchObject({ changeSeqHead: 7 });
  });

  it('L24b AC 94: a dead link makes room after its ping stays without an answer', async () => {
    const first = await desktop();
    await first.hello();
    // Its network went away. The host was not told.
    first.ws.pause();
    const second = await desktop();
    const answer = second.call.system.v1.version({});
    await vi.waitFor(() => {
      host.clock.advance(1_000);
      expect(host.sockets[0]?.readyState).toBe(WebSocket.CLOSED);
    });
    expect((await answer).coreVersion).toBe('1.0.0');
  });

  it('answers what this version does not have with a code', async () => {
    const { call } = await desktop();
    await expect(call.hostlink.runtimes.list({})).rejects.toMatchObject({
      code: 'host.unsupported_operation',
    });
  });

  it('L24b §5.26: the kill switch names the runs that it paused', async () => {
    const { call } = await desktop();
    expect(await call.hostlink.killSwitch({ engaged: true })).toEqual({
      ok: true,
      pausedRunIds: host.runs.active,
    });
    expect(await call.hostlink.killSwitch({ engaged: true })).toEqual({
      ok: true,
      pausedRunIds: [],
    });
    expect(await call.hostlink.killSwitch({ engaged: false })).toEqual({
      ok: true,
      pausedRunIds: [],
    });
  });

  it('R5616: a release lifts what was engaged on the host up to the time that it names', async () => {
    const { call, hello } = await desktop();
    const said = async () => {
      const { killSwitch, killSwitchHere } = await hello();
      return { killSwitch, killSwitchHere };
    };
    const state = createLinkState(h.db);
    await call.hostlink.killSwitch({ engaged: true });
    expect(await said()).toEqual({ killSwitch: true, killSwitchHere: undefined });
    // A device engages it as well. The release that is on its way does not know of that.
    state.switchedHere();
    await call.hostlink.killSwitch({ engaged: false });
    expect(await said()).toEqual({ killSwitch: true, killSwitchHere: 1 });
    state.switchedHere();
    await call.hostlink.killSwitch({ engaged: false, seen: 1 });
    expect(await said()).toEqual({ killSwitch: true, killSwitchHere: 2 });
    await call.hostlink.killSwitch({ engaged: false, seen: 2 });
    expect(await said()).toEqual({ killSwitch: false, killSwitchHere: undefined });
    // What is lifted stays so for a release that is said again, and the next time counts on.
    await call.hostlink.killSwitch({ engaged: false, seen: 2 });
    state.switchedHere();
    expect(state.heldHere()).toBe(3);
  });

  it('L24b §5.13: ends by itself after the idle time, but not with a run', async () => {
    const { hello, ws } = await desktop();
    await hello();
    host.clock.advance(3_600_000);
    expect(host.calls).toEqual([]);
    host.runs.running = 1;
    ws.terminate();
    await vi.waitFor(() => expect(host.server.live).toBeUndefined());
    host.clock.advance(3_600_000);
    expect(host.calls).toEqual([]);
    host.runs.running = 0;
    host.clock.advance(60_000);
    expect(host.calls).toEqual(['idle exit']);
  });
});
