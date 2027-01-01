import { KodaError } from '../../kernel';
import type { Kind } from './commands';

// Attach during managed selection under the runtime lock. A queued launch has
// no lease yet and cannot be awaited by removal while it waits on that lock.
export function createRuntimeConsumers() {
  const active = new Map<AbortController, { kind: Kind; done: Promise<void> }>();
  return {
    attach(controller: AbortController, kind: Kind) {
      let finish = () => {};
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      active.set(controller, { kind, done });
      return () => {
        active.delete(controller);
        finish();
      };
    },
    uses: (controller: AbortController, kind: Kind) => active.get(controller)?.kind === kind,
    // Draft and account probes have no durable server entry to stop.
    async stopProbes(kind: Kind) {
      const waiting = [];
      for (const [controller, lease] of active) {
        if (lease.kind !== kind) continue;
        controller.abort(new KodaError('rpc.cancelled'));
        waiting.push(lease.done);
      }
      await Promise.all(waiting);
    },
  };
}
