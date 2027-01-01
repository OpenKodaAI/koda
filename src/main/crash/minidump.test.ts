import { describe, expect, it } from 'vitest';
import { parseMinidump } from './minidump';
import { PROGRAM, testDump } from './testing';

describe('minidump', () => {
  it('L01 AC 29: tells the process, the time and the modules of the crashing thread', () => {
    expect(parseMinidump(testDump())).toEqual({
      process: 'renderer',
      pid: 4_321,
      at: 1_760_000_000_000,
      uptimeMs: 90_000,
      code: 11,
      program: PROGRAM,
      frames: [
        { path: PROGRAM, offset: 0xabc },
        { path: '/usr/lib/libc.so.6', offset: 0x10 },
      ],
    });
    const arm = parseMinidump(testDump({ machine: 12, kind: 'browser' }));
    expect([arm?.process, arm?.frames.length]).toEqual(['main', 2]);
  });

  it('L29 §5.9.2: nothing of the memory, the registers or the notes comes with it', () => {
    const facts = parseMinidump(testDump({ calls: [0x40_0abc, 0xa0_0010, 0xdead_0000] }));
    // The path of a module is the one text. The envelope says `other` for one of a person.
    expect(facts?.frames.slice(1)).toEqual([
      { path: '/home/KODA-CANARY/hook.so', offset: 0x10 },
      { path: '', offset: -1 },
    ]);
    expect(JSON.stringify({ ...facts, frames: [] })).not.toContain('CANARY');
  });

  it('L29 §5.9.2: a note that is no kind of a process and a time that runs back are unknown', () => {
    expect(parseMinidump(testDump({ kind: 'KODA-CANARY', started: 1_760_000_001 }))).toMatchObject({
      ...{ process: 'unknown', uptimeMs: null },
    });
  });

  it('L29 §5.9.2: the chain of calls has an end when a frame points at itself or below', () => {
    const file = testDump({ calls: [0x40_0001, 0x40_0002, 0x40_0003] });
    const second = file.indexOf(Buffer.from([0x02, 0x00, 0x40, 0, 0, 0, 0, 0])) - 8;
    file.writeBigUInt64LE(0x7f00_0000n, second);
    expect(parseMinidump(file)?.frames).toHaveLength(2);
  });

  it('L29 §5.9.2: a file that is no dump gives nothing', () => {
    expect(parseMinidump(Buffer.alloc(0))).toBeUndefined();
    expect(parseMinidump(Buffer.from('MDMP'))).toBeUndefined();
    expect(parseMinidump(Buffer.alloc(4_096, 'x'))).toBeUndefined();
  });

  it('L29 §5.9.2: a dump cut at any byte is read to its end and never past it', () => {
    const whole = testDump();
    for (let length = 0; length < whole.length; length += 1) {
      const cut = parseMinidump(whole.subarray(0, length));
      if (cut) expect(cut.program).toBe(PROGRAM);
    }
  });

  it('L29 §5.9.2: a dump with flipped bits is read in bounds and in time', () => {
    const whole = testDump();
    let state = 7;
    const next = (below: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * below);
    };
    let read = 0;
    for (let round = 0; round < 20_000; round += 1) {
      const file = Buffer.from(whole);
      for (let flips = 1 + next(8); flips > 0; flips -= 1) {
        const at = next(file.length);
        file[at] = next(3) === 0 ? 0xff : (file[at] ?? 0) ^ (1 << next(8));
      }
      const facts = parseMinidump(file);
      if (!facts) continue;
      read += 1;
      expect(facts.frames.length).toBeLessThanOrEqual(50);
      expect(['main', 'renderer', 'gpu', 'utility', 'unknown']).toContain(facts.process);
    }
    // Both ends of the rule were tried: some are still dumps and some are none.
    expect(read).toBeGreaterThan(100);
    expect(read).toBeLessThan(20_000);
  });
});
