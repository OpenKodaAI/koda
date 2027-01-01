/**
 * Typed in-process event bus (L00 §4.6). Synchronous delivery in subscription order; a throwing
 * handler is reported to `onError` and does not stop the others.
 */
export type Handler<T> = (payload: T) => void;

export interface EventBus<Events extends Record<string, unknown>> {
  on<K extends keyof Events>(name: K, handler: Handler<Events[K]>): () => void;
  emit<K extends keyof Events>(name: K, payload: Events[K]): void;
  /** Resolves with the next payload of `name`; rejects with the signal's reason when aborted. */
  next<K extends keyof Events>(name: K, signal?: AbortSignal): Promise<Events[K]>;
}

export function createEventBus<Events extends Record<string, unknown>>(
  onError: (error: unknown, name: keyof Events) => void = () => {},
): EventBus<Events> {
  const handlers = new Map<keyof Events, Set<Handler<never>>>();

  const on: EventBus<Events>['on'] = (name, handler) => {
    let set = handlers.get(name);
    if (!set) handlers.set(name, (set = new Set()));
    set.add(handler as Handler<never>);
    return () => {
      set.delete(handler as Handler<never>);
    };
  };

  return {
    on,
    emit(name, payload) {
      for (const handler of [...(handlers.get(name) ?? [])]) {
        try {
          (handler as Handler<typeof payload>)(payload);
        } catch (error) {
          onError(error, name);
        }
      }
    },
    next(name, signal) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        const abort = () => {
          off();
          reject(signal?.reason);
        };
        const off = on(name, (payload) => {
          off();
          signal?.removeEventListener('abort', abort);
          resolve(payload);
        });
        signal?.addEventListener('abort', abort, { once: true });
      });
    },
  };
}

/** Events the kernel itself emits. Modules declare theirs in their `ports.ts`. */
export interface KernelEvents extends Record<string, unknown> {
  /** A write transaction that appended change-feed rows committed; `head` is the new head. */
  'feed.appended': { head: number };
  'core.stopping': { reason: string };
  /** OS power and session events forwarded by main (L01 §3.5, §5.6); not stored. */
  'power.suspended': { at: string };
  'power.resumed': { at: string };
  'screen.locked': { at: string };
  'screen.unlocked': { at: string };
  'network.changed': { online: boolean };
}
