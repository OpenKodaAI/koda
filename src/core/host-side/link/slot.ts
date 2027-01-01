import { inBackground, type Logger } from '../../kernel';
import { LINK_CLOSE, type LinkChannel } from '../../link';

/** The host asks its live link this long before it believes a second desktop (L24b §5.14 step 3). */
export const RIVAL_PING_MS = 5_000;

export interface Slot {
  /**
   * Makes this channel the link of the namespace. False when the live one still answers: then the
   * new one is closed with `busy`.
   */
  take(channel: LinkChannel): Promise<boolean>;
  live(): LinkChannel | undefined;
  /** Runs each time that the last link ends. */
  onFree(listener: () => void): void;
}

/** One link for each namespace. Two that come at the same time are looked at one after the other. */
export function createSlot(logger?: Pick<Logger, 'warn'>): Slot {
  let live: LinkChannel | undefined;
  let turn: Promise<unknown> = Promise.resolve();
  const listeners: (() => void)[] = [];

  async function decide(channel: LinkChannel): Promise<boolean> {
    const before = live;
    if (before) {
      if (await before.answers(RIVAL_PING_MS)) {
        channel.close(LINK_CLOSE.busy);
        return false;
      }
      before.cut();
    }
    live = channel;
    void channel.closed.then(() => {
      if (live !== channel) return;
      live = undefined;
      for (const listener of listeners) inBackground(logger, 'the end of a link', listener);
    });
    return true;
  }
  return {
    take(channel) {
      const mine = turn.then(() => decide(channel));
      turn = mine.catch(() => undefined);
      return mine;
    },
    live: () => live,
    onFree: (listener) => void listeners.push(listener),
  };
}
