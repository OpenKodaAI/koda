import { describe, expect, it } from 'vitest';
import { CORE_WAITING_BYTES } from './attached';
import { RELAY_CLOSE } from './protocol';
import { STRANGER_BYTES } from './reader';
import { CORE_STRANGERS, roomIdOf } from './rooms';
import { DEVICE_WAITING_BYTES, OPENED_PER_SECOND } from './streams';
import { KEY, ROOM, fakePipe, rig } from './testing';

const bytes = (length: number, value = 7) => new Uint8Array(length).fill(value);
const data = (core: ReturnType<ReturnType<typeof rig>['core']>, streamId: number) =>
  core.streams.filter((frame) => frame?.kind === 'data' && frame.streamId === streamId);

describe('the room of a Core', () => {
  it('L24 AC 23: a socket that knows the room id only cannot attach as the Core', () => {
    const { core, rooms } = rig();
    const real = core();
    expect(real.controls).toEqual([{ type: 'attached', v: 1, roomId: ROOM }]);
    const thief = core({ roomKey: ROOM });
    expect(thief.state.closed).toBe(RELAY_CLOSE.room);
    expect(thief.controls).toEqual([]);
    expect(real.state.closed).toBeUndefined();
    expect(rooms.isAttached(ROOM)).toBe(true);
  });

  it('L24 AC 28: refuses the key of another room and a list of files', () => {
    const { core, device, rooms } = rig();
    const other = 'b'.repeat(43);
    expect(core({ roomKey: other }).state.closed).toBe(RELAY_CLOSE.room);
    expect(rooms.has(roomIdOf(other))).toBe(false);
    expect(core({ files: { 'index.html': 'x' } }).state.closed).toBe(RELAY_CLOSE.refused);
    expect(device('phone', ROOM).refused).toBe(true);
  });

  it('refuses another version, and binary or broken text before an attachment', () => {
    const { core, rooms } = rig();
    expect(core({ v: 2 }).state.closed).toBe(RELAY_CLOSE.refused);
    for (const message of [bytes(20), 'x', '{"type":"stream-verified","streamId":1}']) {
      const socket = fakePipe();
      rooms.core(socket.pipe, 'x').message(message);
      expect(socket.state.closed).toBe(RELAY_CLOSE.refused);
    }
  });

  it('gives a Core five seconds, and the last places to the newest', () => {
    const { rooms, clock } = rig();
    const sockets = Array.from({ length: CORE_STRANGERS + 1 }, () => {
      const socket = fakePipe();
      rooms.core(socket.pipe, 'one');
      return socket;
    });
    expect(sockets.map(({ state }) => state.closed)).toEqual([
      RELAY_CLOSE.tooMany,
      ...Array.from({ length: CORE_STRANGERS }, () => undefined),
    ]);
    clock.pass(4_999);
    expect(sockets[1]?.state.closed).toBeUndefined();
    clock.pass(1);
    expect(sockets[1]?.state.closed).toBe(RELAY_CLOSE.again);
    expect(clock.timers).toBe(0);
  });

  it('the second attachment of a room replaces the first, whose devices come back', () => {
    const { core, device } = rig();
    const first = core();
    const phone = device();
    const second = core();
    expect(first.state.closed).toBe(RELAY_CLOSE.replaced);
    expect(phone.state.closed).toBe(RELAY_CLOSE.again);
    first.events.closed();
    expect(device().refused).toBe(false);
    expect(second.streams).toMatchObject([{ kind: 'open', streamId: 1 }]);
    // What the old socket still says is not heard.
    first.stream({ kind: 'data', streamId: 1, payload: bytes(1) });
    expect(second.state.closed).toBeUndefined();
  });

  it('ends an attached Core that sends a frame that does not read', () => {
    for (const bad of ['{}', bytes(3)]) {
      const { core, device } = rig();
      const socket = core();
      const phone = device();
      socket.events.message(bad);
      expect(socket.state.closed).toBe(RELAY_CLOSE.refused);
      expect(phone.state.closed).toBe(RELAY_CLOSE.again);
      expect(device().refused).toBe(true);
    }
  });

  it('a repeated attachment needs the key of this socket', () => {
    const other = 'b'.repeat(43);
    const { core } = rig([ROOM, roomIdOf(other)]);
    const socket = core();
    socket.say({ type: 'attach', v: 1, roomKey: KEY, ingress: true });
    expect(socket.state.closed).toBeUndefined();
    socket.say({ type: 'attach', v: 1, roomKey: other });
    expect(socket.state.closed).toBe(RELAY_CLOSE.refused);
  });
});

describe('the streams of devices', () => {
  it('carries bytes both ways and tells each end that the other left', () => {
    const { core, device } = rig();
    const desktop = core();
    const phone = device();
    phone.say(bytes(3, 1));
    desktop.stream({ kind: 'data', streamId: 1, payload: bytes(2, 9) });
    expect(phone.got).toEqual([bytes(2, 9)]);
    phone.leave();
    const second = device();
    desktop.stream({ kind: 'close', streamId: 2, code: 4401, payload: bytes(0) });
    expect(second.state.closed).toBe(4401);
    expect(desktop.streams).toEqual([
      { kind: 'open', streamId: 1, payload: bytes(0) },
      { kind: 'data', streamId: 1, payload: bytes(3, 1) },
      { kind: 'close', streamId: 1, code: 1000, payload: bytes(0) },
      { kind: 'open', streamId: 2, payload: bytes(0) },
    ]);
    // They crossed.
    desktop.stream({ kind: 'data', streamId: 1, payload: bytes(1) });
    desktop.verify(1);
    expect(desktop.state.closed).toBeUndefined();
  });

  it('sends only a close code that a WebSocket may send', () => {
    for (const code of [0, 999, 1005, 1006, 1015, 2999, 5000]) {
      const { core, device } = rig();
      const desktop = core();
      const phone = device();
      desktop.stream({ kind: 'close', streamId: 1, code, payload: bytes(0) });
      expect(phone.state.closed).toBe(1000);
    }
  });

  it('L24 AC 35: a stranger has five seconds, and a fifth pushes out the oldest', () => {
    const { core, device, clock } = rig();
    const desktop = core();
    const strangers = [device(), device(), device(), device()];
    clock.pass(4_000);
    const fifth = device();
    expect(strangers.map(({ state }) => state.closed)).toEqual([
      4429,
      undefined,
      undefined,
      undefined,
    ]);
    clock.pass(999);
    expect(strangers[1]?.state.closed).toBeUndefined();
    clock.pass(1);
    expect(strangers.slice(1).map(({ state }) => state.closed)).toEqual([1012, 1012, 1012]);
    expect(fifth.state.closed).toBeUndefined();
    clock.pass(4_000);
    expect(fifth.state.closed).toBe(1012);
    expect(desktop.streams.filter((frame) => frame?.kind === 'close')).toHaveLength(5);
  });

  it('L24 AC 35: a flood from one address pushes itself out and not the phone', () => {
    const { core, device, clock } = rig();
    const desktop = core();
    const flood = Array.from({ length: 4 }, () => device('flood'));
    const phone = device('phone');
    for (let turn = 0; turn < 40; turn += 1) flood.push(device('flood'));
    expect(phone.state.closed).toBeUndefined();
    desktop.verify(5);
    clock.pass(60_000);
    expect(phone.state.closed).toBeUndefined();
    phone.say(bytes(1));
    expect(data(desktop, 5)).toHaveLength(1);
  });

  it('R4894: hands on 20 new sockets of one address in a second, and those of the others', () => {
    const { core, device, clock } = rig();
    const desktop = core();
    const opened = () => desktop.streams.filter((frame) => frame?.kind === 'open').length;
    const flood = Array.from({ length: 50 }, () => device('flood'));
    expect(opened()).toBe(OPENED_PER_SECOND);
    expect(flood.at(-1)?.state.closed).toBe(RELAY_CLOSE.tooMany);
    flood.at(-1)?.say(bytes(1));
    flood.at(-1)?.leave();
    const phone = device('phone');
    expect(phone.state.closed).toBeUndefined();
    expect(opened()).toBe(OPENED_PER_SECOND + 1);
    clock.pass(1_000);
    expect(device('flood').state.closed).toBeUndefined();
  });

  it('L24 AC 35: the fifth verified stream is closed and the four stay', () => {
    const { core, device, clock } = rig();
    const desktop = core();
    const phones = [1, 2, 3, 4].map((id) => {
      const phone = device();
      desktop.verify(id);
      return phone;
    });
    const fifth = device();
    expect(fifth.state.closed).toBeUndefined();
    desktop.verify(5);
    expect(fifth.state.closed).toBe(4429);
    clock.pass(120_000);
    expect(phones.map(({ state }) => state.closed)).toEqual(Array(4).fill(undefined));
    phones[0]?.leave();
    const sixth = device();
    desktop.verify(6);
    clock.pass(60_000);
    expect(sixth.state.closed).toBeUndefined();
  });

  it('takes 100 messages of a socket in a second and leaves the rest unread', () => {
    const { core, device, clock } = rig();
    const desktop = core();
    const phone = device();
    desktop.verify(1);
    for (let at = 0; at < 100; at += 1) phone.say(bytes(1, at));
    expect(phone.state.paused).toBe(false);
    phone.say(bytes(1, 100));
    phone.say(bytes(1, 101));
    expect(phone.state.paused).toBe(true);
    expect(data(desktop, 1)).toHaveLength(100);
    clock.pass(999);
    expect(data(desktop, 1)).toHaveLength(100);
    clock.pass(1);
    expect(data(desktop, 1).map((frame) => frame?.payload[0])).toEqual(
      Array.from({ length: 102 }, (_, at) => at),
    );
    expect(phone.state.paused).toBe(false);
  });

  it('does not read more of a stranger than it may send before the Core knows it', () => {
    const { core, device } = rig();
    const desktop = core();
    const phone = device();
    const part = STRANGER_BYTES / 8;
    for (let at = 0; at < 8; at += 1) phone.say(bytes(part));
    expect(phone.state.paused).toBe(false);
    phone.say(bytes(1));
    expect(phone.state.paused).toBe(true);
    expect(data(desktop, 1)).toHaveLength(8);
    desktop.verify(1);
    expect(phone.state.paused).toBe(false);
    expect(data(desktop, 1)).toHaveLength(9);
  });

  it('stops reading devices while the Core does not read, and closes a device that does not', () => {
    const { core, device } = rig();
    const desktop = core({}, { slow: true });
    const phone = device();
    desktop.verify(1);
    const part = 60_000;
    let sent = 0;
    while (!phone.state.paused) {
      phone.say(bytes(part));
      sent += 1;
    }
    expect(sent * part).toBeGreaterThan(CORE_WAITING_BYTES);
    expect(sent * part).toBeLessThan(CORE_WAITING_BYTES + 3 * part);
    desktop.flush();
    expect(phone.state.paused).toBe(false);
    expect(data(desktop, 1)).toHaveLength(sent);

    phone.state.slow = true;
    const frame = { kind: 'data' as const, streamId: 1, payload: bytes(65_535) };
    const fits = Math.floor(DEVICE_WAITING_BYTES / 65_535);
    for (let at = 0; at < fits; at += 1) desktop.stream(frame);
    expect(phone.state.closed).toBeUndefined();
    desktop.stream(frame);
    desktop.stream(frame);
    expect(phone.state.closed).toBe(1013);
    desktop.flush();
    expect(desktop.streams.at(-1)).toMatchObject({ kind: 'close', streamId: 1, code: 1013 });
  });

  it('a text of a device ends it, and nothing of it reaches the Core', () => {
    const { core, device } = rig();
    const desktop = core();
    const phone = device();
    phone.say('{"type":"ingress-answer"}');
    phone.say(bytes(1));
    expect(phone.state.closed).toBe(4400);
    expect(desktop.streams.map((frame) => frame?.kind)).toEqual(['open', 'close']);
    expect(desktop.controls).toHaveLength(1);
  });
});

it('stops with a close that says to come back, and leaves no timer', () => {
  const { core, device, rooms, clock, log } = rig();
  const desktop = core();
  const phone = device();
  rooms.stop();
  expect([desktop.state.closed, phone.state.closed]).toEqual([1012, 1012]);
  log.flush();
  expect(clock.timers).toBe(0);
});
