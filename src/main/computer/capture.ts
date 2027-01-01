import type { BridgeResult } from '@koda/contracts/host-bridge';
import { KodaError } from '@koda/contracts/errors';
import type { MainClock } from '../crash-history';

export interface PixelSize {
  widthPx: number;
  heightPx: number;
}

/** A picture of one screen, still in the form of Electron. */
export interface Shot {
  /** Empty where the system names no screen. */
  displayId: string;
  size: PixelSize;
  resize(size: PixelSize): Shot;
  /** BGRA, top row first. */
  pixels(): Uint8Array;
}

export interface ScreenSource {
  displayIds(): string[];
  /** One picture of every screen, at most as large as `size`. */
  shots(size: PixelSize): Promise<Shot[]>;
}

export type Frame = BridgeResult<'computer.capture'>;

/** The bridge gives up after one second, and this answers first. */
const LIMIT_MS = 950;
/** Electron keeps the proportions, so a side can be a pixel off. More is another screen. */
const ROUNDING = 2;

const failed = () => new KodaError('computer.capture_timeout');

/** One picture of the screen that was asked for, in the size that was asked for (L23 §5.3). */
export function createCapture(source: ScreenSource, clock: MainClock) {
  /** Electron answers one request at a time. */
  let last: Promise<unknown> = Promise.resolve();

  async function shoot(displayId: string, size: PixelSize, expired: () => boolean): Promise<Frame> {
    if (expired() || !source.displayIds().includes(displayId)) throw failed();
    const shots = await source.shots(size);
    // It can leave while the picture is taken.
    const ids = source.displayIds();
    if (expired() || !ids.includes(displayId)) throw failed();
    const named = shots.find((shot) => shot.displayId === displayId);
    const [only] = shots;
    // Only one screen and one picture without a name: it is that screen.
    const shot =
      named ??
      (ids.length === 1 && shots.length === 1 && only?.displayId === '' ? only : undefined);
    if (!shot) throw failed();
    const off = Math.max(
      Math.abs(shot.size.widthPx - size.widthPx),
      Math.abs(shot.size.heightPx - size.heightPx),
    );
    if (off > ROUNDING) throw failed();
    const bitmap = (off === 0 ? shot : shot.resize(size)).pixels();
    if (bitmap.byteLength !== size.widthPx * size.heightPx * 4) throw failed();
    return { bitmap: bitmap as Frame['bitmap'], ...size };
  }

  return (displayId: string, size: PixelSize): Promise<Frame> =>
    new Promise((resolve, reject) => {
      let late = false;
      const cancel = clock.setTimer(LIMIT_MS, () => {
        late = true;
        reject(failed());
      });
      const turn = last.then(() => shoot(displayId, size, () => late));
      last = turn.catch(() => undefined);
      turn
        .then(resolve, (error: unknown) => {
          reject(error instanceof KodaError ? error : failed());
        })
        .finally(cancel);
    });
}
