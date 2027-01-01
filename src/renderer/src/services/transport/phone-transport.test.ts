import { newKeyPair } from '@koda/noise';
import { describe, expect, it, vi } from 'vitest';
import { FakeCore, handTimers, settle, testRandom } from './fake-core';
import { SILENCE_MS } from './noise-channel';
import { createPhoneTransport, type PhoneTransportOptions } from './phone-transport';
import type { LinkEvent } from './types';

const ORIGIN = `https://relay.test/r/${'r'.repeat(43)}/`;

function setup(change: Partial<PhoneTransportOptions> = {}) {
  const core = new FakeCore(ORIGIN);
  const key = newKeyPair(testRandom);
  const clock = handTimers();
  const events: LinkEvent[] = [];
  const refused = vi.fn();
  const transport = createPhoneTransport({
    url: 'wss://relay.test/r/room/rpc',
    origin: ORIGIN,
    openSocket: core.openSocket,
    access: () => Promise.resolve({ key, coreKey: core.key.publicKey }),
    greeted: () => Promise.resolve('stay'),
    refused,
    timers: clock.timers,
    random: () => 0.5,
    ...change,
  });
  transport.onLink((event) => events.push(event));
  return { core, key, clock, events, refused, transport };
}

describe('the transport of the phone (L24 §5.5, L30 §4.1)', () => {
  it('L24 §5.5: shows its key to the Core and nothing readable to the way', async () => {
    const { core, key, transport, events } = setup();
    await settle();
    expect(events).toEqual([{ type: 'open' }]);
    expect(core.last.phoneKey).toEqual(key.publicKey);
    void transport.client.system.ping({}).catch(() => undefined);
    await settle();
    expect(core.last.heard.join()).toContain('system/ping');
    const wire = core.last.wire.map((part) => String.fromCharCode(...part)).join();
    expect(wire).not.toContain('ping');
    transport.dispose();
  });

  it('L24 §5.5: takes the last word out of the channel and forgets the access only for it', async () => {
    const { core, transport, events, refused, clock } = setup();
    await settle();
    core.last.says('{"refused":"revoked"}');
    core.last.closes(4401);
    await settle();
    expect(refused).toHaveBeenCalledExactlyOnceWith('revoked');
    expect(events.slice(1)).toEqual([{ type: 'close' }, { type: 'refused', reason: 'unpaired' }]);
    expect(clock.waiting()).toEqual([]);
    transport.dispose();
  });

  it.each([4401, 4429, 1006, 1012])('R4788: comes back after a bare %d', async (code) => {
    const { core, transport, events, refused, clock } = setup();
    await settle();
    core.last.closes(code);
    await settle();
    expect(events.at(-1)).toEqual({ type: 'close' });
    clock.run(500);
    await settle();
    expect(core.sockets).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'open' });
    expect(refused).not.toHaveBeenCalled();
    transport.dispose();
  });

  it('R4788: keeps trying a Core that does not know it, slower each time', async () => {
    const { core, transport, refused, clock } = setup();
    core.stranger = true;
    const waits: number[] = [];
    for (let round = 0; round < 7; round += 1) {
      await settle();
      waits.push(...clock.waiting().filter((ms) => ms !== SILENCE_MS));
      clock.run();
    }
    expect(waits).toEqual([500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);
    expect(refused).not.toHaveBeenCalled();
    transport.dispose();
  });

  it('L24 §5.5: does not take another Core, or the same one at another address', async () => {
    for (const other of [newKeyPair(testRandom).publicKey, undefined]) {
      const { core, transport, events } = setup({
        ...(other
          ? { access: () => Promise.resolve({ key: newKeyPair(testRandom), coreKey: other }) }
          : { origin: 'https://relay.test/' }),
      });
      await settle();
      expect(core.sockets).toHaveLength(1);
      expect(events).toEqual([{ type: 'close' }]);
      transport.dispose();
    }
  });

  it('L30 §4.1: a line that says nothing for 45 s is dead', async () => {
    const { transport, events, clock } = setup();
    await settle();
    clock.run(SILENCE_MS);
    await settle();
    expect(events.at(-1)).toEqual({ type: 'close' });
    expect(clock.waiting()).toEqual([500]);
    transport.dispose();
  });

  it('L24 §6: makes no call when the page loads again or the versions do not fit', async () => {
    const left = setup({ greeted: () => Promise.resolve('leave') });
    await settle();
    expect(left.events).toEqual([]);
    expect(left.core.last.heard).toEqual([]);
    const old = setup({ greeted: () => Promise.resolve('incompatible') });
    await settle();
    expect(old.events).toEqual([{ type: 'refused', reason: 'incompatible' }]);
    expect(old.core.last.heard).toEqual([]);
  });

  it('is unpaired without a key, and connects once there is one', async () => {
    const core = new FakeCore(ORIGIN);
    const kept: { access?: { key: ReturnType<typeof newKeyPair>; coreKey: Uint8Array } } = {};
    const { transport, events } = setup({
      openSocket: core.openSocket,
      access: () => Promise.resolve(kept.access),
    });
    await settle();
    expect(core.sockets).toEqual([]);
    expect(events).toEqual([{ type: 'refused', reason: 'unpaired' }]);
    kept.access = { key: newKeyPair(testRandom), coreKey: core.key.publicKey };
    transport.reconnect();
    await settle();
    expect(events.at(-1)).toEqual({ type: 'open' });
    transport.dispose();
  });
});
