import type { BridgeResult } from '@koda/contracts/host-bridge';
import type { Display } from '@koda/contracts/computer-bridge';
import type { Frame, PixelSize } from './capture';

type Result = BridgeResult<'computer.selfTest'>;

/** Pictures taken while the mark of the second look appears. */
const LOOKS = 10;
const BYTES = 4;

/** Every pixel is the same, or nothing was drawn. */
export function isUniform(bitmap: Uint8Array): boolean {
  if (bitmap.byteLength < BYTES || bitmap.byteLength % BYTES !== 0) return true;
  const pixels = new Uint32Array(
    bitmap.byteOffset % BYTES === 0 ? bitmap.buffer : bitmap.slice().buffer,
    bitmap.byteOffset % BYTES === 0 ? bitmap.byteOffset : 0,
    bitmap.byteLength / BYTES,
  );
  const [first] = pixels;
  return pixels.every((pixel) => pixel === first);
}

/** No pixel has a colour or a cover: the system refused and drew nothing. */
export function isEmpty(bitmap: Uint8Array): boolean {
  return bitmap.every((byte) => byte === 0);
}

/**
 * Finds a permission that the system names and does not honour (L23 §5.4). A black wallpaper with
 * nothing on it is one colour too. So one colour asks for a second look with a small bright mark
 * of Koda on the screen: a capture that works shows it (R4545).
 */
export function createSelfTest(deps: {
  primary(): Display | undefined;
  capture(displayId: string, size: PixelSize): Promise<Frame>;
  /** Shows the mark and resolves when it is on the screen. The result takes it away. */
  mark(displayId: string): Promise<() => void>;
  /** Null: no driver answered. */
  input(): Promise<boolean | null>;
}) {
  async function look(display: Display): Promise<Uint8Array> {
    const { widthPx, heightPx } = display;
    return (await deps.capture(display.id, { widthPx, heightPx })).bitmap;
  }

  async function capture(): Promise<Result> {
    const display = deps.primary();
    if (!display) return { ok: false, reason: 'blank_frame' };
    const blank: Result = { ok: false, reason: 'blank_frame' };
    try {
      const first = await look(display);
      if (!isUniform(first)) return { ok: true };
      if (isEmpty(first)) return blank;
      const remove = await deps.mark(display.id);
      try {
        for (let i = 0; i < LOOKS; i += 1) if (!isUniform(await look(display))) return { ok: true };
      } finally {
        remove();
      }
      return blank;
    } catch {
      return blank;
    }
  }

  async function input(): Promise<Result> {
    const arrived = await deps.input().catch(() => null);
    if (arrived === null) return { ok: false, reason: 'driver_unavailable' };
    return arrived ? { ok: true } : { ok: false, reason: 'input_dropped' };
  }

  return (kind: 'capture' | 'input'): Promise<Result> => (kind === 'capture' ? capture() : input());
}
