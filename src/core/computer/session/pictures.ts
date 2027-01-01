import type { Display } from '@koda/contracts/computer-bridge';
import { KodaError } from '../../kernel';
import { pictureSize, toPixel } from '../frames/scale';
import type { ActionPicture, PictureRegion, RawFrame } from '../ports';
import { orEnd, type LiveSession } from './live-session';
import type { SessionDeps } from './ports';

/** L23 §5.3. */
const MIN_INTERVAL_MS = 250;
const SCREEN_LIMIT_MS = 1_000;
/** The picture of a host comes over its link. */
const FAR_SCREEN_LIMIT_MS = 15_000;
/** A page draws before it answers, so a slow one gets more time than a screen (R4533). */
const PAGE_LIMIT_MS = 5_000;

export interface StoredPicture extends ActionPicture {
  blobId: string;
}

export interface Pictures {
  /** Captures, scales and stores. Null: the run has no page yet. */
  take(live: LiveSession, region?: PictureRegion): Promise<StoredPicture | null>;
}

export function createPictures(
  deps: Pick<SessionDeps, 'clock' | 'frames' | 'browser' | 'desktop' | 'pictureFor'>,
): Pictures {
  const { clock } = deps;

  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      clock.setTimer(ms, resolve);
    });

  /** Rejects with `computer.capture_timeout`, and tells the work to stop. */
  async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    let cancel: () => void = () => undefined;
    const late = new Promise<never>((_, reject) => {
      cancel = clock.setTimer(ms, () => {
        stop.abort();
        reject(new KodaError('computer.capture_timeout'));
      });
    });
    try {
      return await Promise.race([work(stop.signal), late]);
    } finally {
      cancel();
    }
  }

  async function screen(live: LiveSession, display: Display): Promise<RawFrame> {
    const { id, widthPx, heightPx } = display;
    const host = live.platform?.host;
    if (!host) throw new KodaError('computer.unsupported');
    const limitMs = live.row.input_backend === 'koda-desk' ? FAR_SCREEN_LIMIT_MS : SCREEN_LIMIT_MS;
    const shot = await within(limitMs, () =>
      host.call('computer.capture', { displayId: id, size: { widthPx, heightPx } }),
    );
    // Another size would put every click in the wrong place.
    if (shot.widthPx !== widthPx || shot.heightPx !== heightPx)
      throw new KodaError('computer.capture_timeout');
    return { format: 'bgra', data: shot.bitmap, widthPx, heightPx };
  }

  return {
    async take(live, region) {
      const { limits, modelFormat } = deps.pictureFor(live.actor.runId);
      const since =
        live.capturedAt === null ? MIN_INTERVAL_MS : clock.monotonic() - live.capturedAt;
      if (since < MIN_INTERVAL_MS) await orEnd(live, wait(MIN_INTERVAL_MS - since));
      live.capturedAt = clock.monotonic();
      const { desktop } = live;
      let frame = desktop
        ? await orEnd(live, screen(live, desktop.display))
        : await orEnd(
            live,
            within(PAGE_LIMIT_MS, (signal) => deps.browser.capture(live.actor.runId, signal)),
          );
      if (!frame) return null;
      if (region) {
        if (!desktop || frame.format !== 'bgra') throw new KodaError('computer.unsupported');
        const size = pictureSize(desktop.display.widthPx, desktop.display.heightPx, limits);
        const [x0, y0, x1, y1] = region;
        const from = toPixel({ x: x0, y: y0 }, size, desktop.display);
        const to = toPixel({ x: x1, y: y1 }, size, desktop.display);
        frame = cut(frame, from, to);
      }
      const saved = await orEnd(
        live,
        deps.frames.save({ computerSessionId: live.id, frame, limits, modelFormat }),
      );
      return {
        blobId: saved.stored,
        bytes: saved.forModel,
        mime: `image/${modelFormat}`,
        widthPx: saved.widthPx,
        heightPx: saved.heightPx,
      };
    },
  };
}

type Bitmap = Extract<RawFrame, { format: 'bgra' }>;

/** A part of a screen, both corners included. */
export function cut(
  frame: Bitmap,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Bitmap {
  const left = Math.min(from.x, to.x);
  const top = Math.min(from.y, to.y);
  const widthPx = Math.abs(to.x - from.x) + 1;
  const heightPx = Math.abs(to.y - from.y) + 1;
  const data = new Uint8Array(widthPx * heightPx * 4);
  for (let row = 0; row < heightPx; row += 1) {
    const start = ((top + row) * frame.widthPx + left) * 4;
    data.set(frame.data.subarray(start, start + widthPx * 4), row * widthPx * 4);
  }
  return { format: 'bgra', data, widthPx, heightPx };
}
