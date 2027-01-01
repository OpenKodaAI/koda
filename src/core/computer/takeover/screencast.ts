import type { CDPSession } from 'playwright-core';
import * as z from 'zod';
import type { Clock } from '../../kernel';
import type { BrowserPages } from '../browser/ports';
import type { ViewSize } from './dispatch';

/** Where the page in front is looked up again. A sign-in often opens a window of its own. */
const FOLLOW_MS = 500;
const QUALITY = 60;
const MAX = { maxWidth: 1_280, maxHeight: 1_280 };

const Frame = z.object({
  data: z.string(),
  sessionId: z.number(),
  metadata: z.object({ deviceWidth: z.number().positive(), deviceHeight: z.number().positive() }),
});

export interface CastFrame extends ViewSize {
  jpeg: string;
  /** Counts up. */
  n: number;
  at: number;
}

export interface Screencast {
  frame(): CastFrame | null;
  /** The browser sends the next picture after this one. A slow client gets fewer. */
  taken(): void;
  /** The page that the picture shows. */
  cdp(): CDPSession | null;
  stop(): void;
}

/** The pictures of the page in front of a run. They live in memory and only until the next one. */
export function startScreencast(
  deps: { clock: Clock; pages: Pick<BrowserPages, 'active' | 'cdp'> },
  runId: string,
  changed: () => void,
): Screencast {
  const { clock, pages } = deps;
  let frame: CastFrame | null = null;
  let current: { pageId: string; cdp: CDPSession; off: () => void } | null = null;
  let unanswered: (() => void) | null = null;
  let stopped = false;
  let cancel: () => void = () => undefined;
  let n = 0;

  function leave() {
    current?.off();
    current = null;
    unanswered = null;
  }

  async function show(pageId: string) {
    const cdp = await pages.cdp(runId, pageId);
    if (stopped) return;
    const onFrame = (event: unknown) => {
      const parsed = Frame.safeParse(event);
      if (!parsed.success || current?.cdp !== cdp) return;
      const { data, sessionId, metadata } = parsed.data;
      const scale = Math.min(
        1,
        MAX.maxWidth / metadata.deviceWidth,
        MAX.maxHeight / metadata.deviceHeight,
      );
      n += 1;
      frame = {
        jpeg: data,
        n,
        at: clock.now(),
        widthPx: Math.max(1, Math.round(metadata.deviceWidth * scale)),
        heightPx: Math.max(1, Math.round(metadata.deviceHeight * scale)),
        pageWidth: metadata.deviceWidth,
        pageHeight: metadata.deviceHeight,
      };
      unanswered = () => {
        cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
      };
      changed();
    };
    cdp.on('Page.screencastFrame', onFrame);
    current = {
      pageId,
      cdp,
      off() {
        cdp.off('Page.screencastFrame', onFrame);
        cdp.send('Page.stopScreencast').catch(() => undefined);
      },
    };
    await cdp.send('Page.enable');
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: QUALITY, ...MAX });
  }

  async function follow() {
    const front = pages.active(runId);
    if (front?.id !== current?.pageId) {
      leave();
      // The page can close at any moment. The next look finds another one.
      if (front) await show(front.id).catch(leave);
    }
    if (!stopped) cancel = clock.setTimer(FOLLOW_MS, () => void follow());
  }
  void follow();

  return {
    frame: () => frame,
    taken() {
      unanswered?.();
      unanswered = null;
    },
    cdp: () => current?.cdp ?? null,
    stop() {
      stopped = true;
      cancel();
      leave();
      frame = null;
    },
  };
}
