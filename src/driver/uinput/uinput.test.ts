import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Keymap } from '../x11/keymap';
import { createUinput } from './create';
import { uinputDevice } from './device';
import { DEVICE_KEYS } from './keys';
import { AXIS_MAX, DEVICE_NAME, deviceBytes, setupCalls } from './wire';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'koda-uinput-'));
  dirs.push(dir);
  return dir;
}

/** `struct input_event` as the kernel reads it, without the time. */
function read(bytes: Buffer) {
  expect(bytes.length % 24).toBe(0);
  return Array.from({ length: bytes.length / 24 }, (_, i) => {
    const at = i * 24;
    expect(bytes.readBigUInt64LE(at)).toBe(0n);
    return [bytes.readUInt16LE(at + 16), bytes.readUInt16LE(at + 18), bytes.readInt32LE(at + 20)];
  });
}
const SYN = [0, 0, 0];

/** A layout whose `a` is where a US keyboard has `q`, with `?` above it. */
const layout: Keymap = {
  find: (symbol) =>
    symbol === 0x61
      ? { keycode: 24, shift: false }
      : symbol === 0x3f
        ? { keycode: 24, shift: true }
        : undefined,
  spare: [],
};
function rig(map: Keymap | null = layout) {
  const written: Buffer[] = [];
  const device = uinputDevice({ write: (bytes) => void written.push(bytes), layout: map });
  return { device, events: () => read(Buffer.concat(written)) };
}

describe('the events of a uinput device', () => {
  it('writes a move, a click and a scroll', () => {
    const { device, events } = rig();
    device.move({ x: 100.4, y: AXIS_MAX });
    device.click('right', 1);
    device.scroll(-120, 240);
    expect(events()).toEqual([
      [3, 0, 100],
      [3, 1, 65_535],
      SYN,
      [1, 0x111, 1],
      SYN,
      [1, 0x111, 0],
      SYN,
      [2, 8, -2],
      SYN,
      [2, 6, -1],
      SYN,
    ]);
    expect(() => device.move({ x: AXIS_MAX + 1, y: 0 })).toThrow('computer.driver_failed');
  });

  it('presses the key that has the character in the layout of the person', async () => {
    const { device, events } = rig();
    await device.character('?');
    device.chord('a', ['control', 'shift']);
    device.chord('f13', []);
    const presses = events().filter(([type]) => type === 1);
    expect(presses.map(([, code, down]) => [code, down])).toEqual([
      ...[
        [42, 1],
        [16, 1],
        [16, 0],
        [42, 0],
      ],
      ...[
        [29, 1],
        [42, 1],
        [16, 1],
        [16, 0],
        [42, 0],
        [29, 0],
      ],
      ...[
        [183, 1],
        [183, 0],
      ],
    ]);
  });

  it('types nothing it cannot be sure of', () => {
    const known = rig();
    expect(() => known.device.character('ã')).toThrow('computer.unsupported');
    const blind = rig(null);
    expect(() => blind.device.character('a')).toThrow('computer.unsupported');
    expect(() => blind.device.chord('c', ['control'])).toThrow('computer.unsupported');
    expect([...known.events(), ...blind.events()]).toEqual([]);
    blind.device.chord('tab', ['alt']);
    expect(blind.events()).toHaveLength(8);
  });

  it('lets go of what it holds', () => {
    const { device, events } = rig();
    device.button('left', true);
    device.releaseAll();
    device.releaseAll();
    expect(events().filter(([type]) => type === 1)).toEqual([
      [1, 0x110, 1],
      [1, 0x110, 0],
    ]);
  });
});

describe.runIf(process.platform === 'linux')('the start of a uinput device', () => {
  /** A helper that writes down what it was asked. The file is no device, so nothing else can. */
  function helper(dir: string, status = 0) {
    const program = join(dir, 'helper');
    writeFileSync(program, `#!/bin/sh\nprintf '%s ' "$@" > ${dir}/asked\nexit ${status}\n`);
    chmodSync(program, 0o755);
    return [{ program, args: [] }];
  }

  it('describes the device and asks for each key once', async () => {
    const dir = folder();
    const path = join(dir, 'device');
    writeFileSync(path, '');
    const file = await createUinput({ path, helpers: helper(dir) });
    await file.close();
    const written = readFileSync(path);
    expect(written).toEqual(deviceBytes());
    // `struct uinput_user_dev`: the name, then 64 maxima behind the id.
    expect(written).toHaveLength(1_116);
    expect(written.subarray(0, 80).toString('latin1').replaceAll('\0', '')).toBe(DEVICE_NAME);
    expect([92, 96, 100].map((at) => written.readInt32LE(at))).toEqual([65_535, 65_535, 0]);
    const asked = readFileSync(join(dir, 'asked'), 'utf8').trim().split(' ');
    expect(asked).toEqual(
      setupCalls([...DEVICE_KEYS, 0x110, 0x111, 0x112]).map((call) => call.join(':')),
    );
    expect(asked.at(-1)).toBe(`${0x5501}:0`);
    expect(new Set(asked).size).toBe(asked.length);
    // No key of the system: power, sleep and wake up.
    for (const key of [116, 142, 143]) expect(DEVICE_KEYS).not.toContain(key);
  });

  it('leaves the open file to this process alone, so the device ends with it', async () => {
    const dir = folder();
    const path = join(dir, 'device');
    execFileSync('mkfifo', [path]);
    const reader = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const file = await createUinput({ path, helpers: helper(dir) });
      const bytes = Buffer.alloc(2_000);
      expect(readSync(reader, bytes)).toBe(1_116);
      // Open and empty, then closed by everybody.
      expect(() => readSync(reader, bytes)).toThrow('EAGAIN');
      await file.close();
      expect(readSync(reader, bytes)).toBe(0);
    } finally {
      closeSync(reader);
    }
  });

  it('says that it is not there without the device, the permission or a helper', async () => {
    const dir = folder();
    const missing = join(dir, 'none');
    const refusal = { code: 'computer.unsupported' };
    await expect(createUinput({ path: missing })).rejects.toMatchObject(refusal);
    await expect(createUinput({ path: missing, helpers: [] })).rejects.toMatchObject(refusal);
    // It creates no file in its place.
    expect(() => readFileSync(missing)).toThrow();
  });

  it('fails when the kernel makes no device', async () => {
    const dir = folder();
    const path = join(dir, 'device');
    writeFileSync(path, '');
    const failed = { code: 'computer.driver_failed' };
    await expect(createUinput({ path, helpers: helper(dir, 1) })).rejects.toMatchObject(failed);
    // The real helpers meet a file that is no device.
    await expect(createUinput({ path })).rejects.toMatchObject(failed);
  });
});
