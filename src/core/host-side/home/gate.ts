import { KodaError } from '../../kernel';
import type { LinkChannel } from '../../link';
import { OFFLINE, type HomeClient } from './ports';

/**
 * Whether the desktop is there (L24b §5.19). It answers reads as soon as it said hello. A write
 * goes to it only when nothing from before waits any more, so that no write overtakes another.
 */
export interface Link {
  home: HomeClient;
  channel: Pick<LinkChannel, 'calls'>;
  greeted: boolean;
  /** The backlog is through. */
  live: boolean;
}

export function createGate() {
  let link: Link | undefined;
  const waiting = new Set<() => void>();
  const up = () => (link?.channel.calls.readyState === 1 ? link : undefined);
  const wake = () => {
    for (const go of [...waiting]) go();
  };

  return {
    /** Whoever is there, also while the steps of a new link still run. */
    there: up,
    opened(home: HomeClient, channel: Link['channel']): Link {
      link = { home, channel, greeted: false, live: false };
      return link;
    },
    closed(over: Link): void {
      if (link === over) link = undefined;
    },
    greeted(): void {
      if (link) link.greeted = true;
    },
    /** A page left nothing. */
    drained(): void {
      if (!link) return;
      link.live = true;
      wake();
    },
    /** A call of this link waits now, so the next ones wait behind it. */
    behind(): void {
      if (link) link.live = false;
    },
    reads: () => {
      const now = up();
      return now?.greeted ? now : undefined;
    },
    writes: () => {
      const now = up();
      return now?.live ? now : undefined;
    },
    /** For a call that is never written down. It fails at once when nobody is there (§5.19). */
    async whenLive(signal: AbortSignal, first: boolean): Promise<Link> {
      if (first && !up()) throw new KodaError(OFFLINE);
      for (;;) {
        if (signal.aborted) throw new KodaError('context.cancelled');
        const now = up();
        if (now?.live) return now;
        await new Promise<void>((resolve) => {
          const go = () => {
            waiting.delete(go);
            signal.removeEventListener('abort', go);
            resolve();
          };
          waiting.add(go);
          signal.addEventListener('abort', go, { once: true });
        });
      }
    },
  };
}
export type Gate = ReturnType<typeof createGate>;
