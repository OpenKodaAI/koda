import { afterAll, describe, expect, it } from 'vitest';
import { sample } from '../../../../test/fixtures/timing';
import { realClock } from '../../kernel';
import { createFrameEncoder } from './encoder';
import { DEFAULT_LIMITS } from './scale';
import { screen } from './testing';

/**
 * Run with KODA_COMPUTER_BENCH=local. The second half of L27 B29: the pixels of one screen of
 * 2560×1600, from main to the two pictures. `computer.electron.ts` measures the capture before it.
 */

/** Windows with text: a flat background, and grain in every third row that no codec can skip. */
function busyScreen(widthPx: number, heightPx: number) {
  const frame = screen(widthPx, heightPx, [245, 246, 248]);
  let grain = 1;
  for (let row = 0; row < heightPx; row += 3)
    for (let at = row * widthPx * 4; at < (row + 1) * widthPx * 4; at += 4) {
      grain = (grain * 48_271) % 2_147_483_647;
      frame.data.fill(grain % 256, at, at + 3);
    }
  return frame;
}

describe.runIf(process.env['KODA_COMPUTER_BENCH'] === 'local')('pictures (L23 §8)', () => {
  const encoder = createFrameEncoder({ clock: realClock });
  afterAll(() => encoder.close());

  it('scales and encodes a screen of 2560×1600', async () => {
    const plain = screen(2560, 1600);
    const busy = busyScreen(2560, 1600);
    const flat = await sample(40, () => encoder.frame(plain, DEFAULT_LIMITS, 'png'));
    const full = await sample(40, () => encoder.frame(busy, DEFAULT_LIMITS, 'png'));
    console.warn('[computer] one colour', JSON.stringify(flat));
    console.warn('[computer] windows with text', JSON.stringify(full));
    expect(full.n).toBe(40);
  }, 120_000);
});
