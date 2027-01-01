import { createCheck } from './check';
import { createFlush } from './flush';
import type { HostHomeDeps } from './ports';
import { createHomeServices } from './services';

export type * from './ports';
export { askedByHost, createDelegations, type Delegations } from './delegations';
export { createMcpCalls, type McpCalls, type McpOwner, type PreparedMcp } from './mcp';
export { pruneHostRuns } from './prune';
export {
  createHomeCalls,
  type HomeCallRow,
  type HomeCalls,
  type HomeOutcome,
  type IsOver,
} from './calls';

/** What the runs on hosts ask of this desktop (L24b §5.19). */
export function createHostHome(deps: HostHomeDeps) {
  const check = createCheck(deps);
  const flush = createFlush(deps);
  deps.cores.step({ number: 6, name: 'what the host kept', run: (session) => flush.run(session) });
  return {
    serve: createHomeServices({
      ...deps,
      check,
      late(hostId) {
        const session = deps.cores.current(hostId);
        if (!session) return;
        session.ready
          .then(() => flush.run(session))
          // The link is gone, and the next one asks again.
          .catch(() => undefined);
      },
    }),
  };
}
export type HostHome = ReturnType<typeof createHostHome>;
