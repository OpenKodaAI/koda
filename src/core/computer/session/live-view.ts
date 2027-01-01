import type * as z from 'zod';
import type { ComputerLiveFrameSchema } from '@koda/contracts/entities/computer';
import { KodaError, toIso, Waker, type Clock } from '../../kernel';
import type { Frames } from '../frames';
import type { LiveSession } from './live-session';
import type { Machine } from './machine';

/** Two pictures a second, however many clients watch (L23 §3.1). */
export const LIVE_INTERVAL_MS = 500;
const HEARTBEAT_MS = 15_000;

export type LiveItem = z.infer<typeof ComputerLiveFrameSchema>;
export type LiveEvent =
  | { type: 'items'; items: LiveItem[]; cursor: number }
  | { type: 'heartbeat'; at: string }
  | { type: 'end'; reason: 'completed' };

interface Shared {
  viewers: Set<() => void>;
  item: LiveItem | null;
  /** Counts up with each picture. */
  n: number;
  cancel: () => void;
}

/**
 * `computer.live`: small pictures of the last screen or page that the session saw. One timer for
 * each session with a viewer makes them. Nothing is captured for it, and nothing is stored.
 */
export function createLiveView(deps: { clock: Clock; machine: Machine; frames: Frames }) {
  const { clock, machine, frames } = deps;
  const shared = new Map<string, Shared>();

  async function draw(live: LiveSession, view: Shared) {
    if (live.row.state !== 'taken_over') {
      const picture = await frames.previewOf(live.id);
      // It can be taken over or ended while the worker draws.
      if (picture && picture.at !== view.item?.at && !hidden(live)) {
        const { jpeg, at, widthPx, heightPx } = picture;
        view.item = { jpeg: Buffer.from(jpeg).toString('base64'), at, widthPx, heightPx };
        view.n += 1;
        for (const viewer of view.viewers) viewer();
      }
    }
    if (shared.get(live.id) !== view) return;
    view.cancel = clock.setTimer(LIVE_INTERVAL_MS, () => void draw(live, view));
  }
  const hidden = (live: LiveSession) => ['taken_over', 'ended'].includes(live.row.state);

  async function* watch(id: string, signal: AbortSignal): AsyncGenerator<LiveEvent> {
    const live = machine.need(id);
    let view = shared.get(id);
    if (!view) {
      view = { viewers: new Set(), item: null, n: 0, cancel: () => undefined };
      shared.set(id, view);
      void draw(live, view);
    }
    const mine = view;
    const waker = new Waker<'change'>(clock);
    const wake = () => waker.notify('change');
    mine.viewers.add(wake);
    live.watchers.add(wake);
    let seen = 0;
    try {
      while (!signal.aborted) {
        if (live.row.state === 'ended') {
          yield { type: 'end', reason: 'completed' };
          return;
        }
        if (mine.item && mine.n > seen && !hidden(live)) {
          seen = mine.n;
          yield { type: 'items', items: [mine.item], cursor: seen };
          continue;
        }
        const reason = await waker.wait(HEARTBEAT_MS, signal);
        if (reason === 'abort') return;
        if (reason === 'timeout') yield { type: 'heartbeat', at: toIso(clock.now()) };
      }
    } finally {
      mine.viewers.delete(wake);
      live.watchers.delete(wake);
      if (mine.viewers.size === 0 && shared.get(id) === mine) {
        shared.delete(id);
        mine.cancel();
      }
    }
  }

  return {
    /** Rejects with `computer.not_found` or `computer.ended` before the stream begins. */
    open(id: string, signal: AbortSignal): AsyncGenerator<LiveEvent> {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      machine.need(id);
      return watch(id, signal);
    },
    viewed: () => shared.size,
  };
}
