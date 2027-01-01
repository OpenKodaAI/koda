import { desktopServesContract } from '@koda/contracts/link';
import { inBackground } from '../../kernel';
import { linkClient, type LinkChannel } from '../../link';
import type { HostlinkServices } from '../link';
import { createCalls, NOT_MADE } from './calls';
import { createFlush } from './flush';
import { createGate } from './gate';
import { OFFLINE, type HomeCall, type HomeClient, type HostHomeDeps, type Reply } from './ports';
import { createDeferred, MOST_PENDING, ReplySchema } from './store';
import { createWorkerEnds } from './workers';

type Fill = Parameters<HomeClient['vault']['requestFill']>[0];

export type * from './ports';
export { isRead, type Found } from './procedure';

/**
 * What the tools of a run here use instead of an owner of their own (L24b §5.19): memories,
 * knowledge, tasks, routines, skills and workers are the desktop's. Without a link a write waits
 * in the database of this host and the run goes on.
 */
export function createHostHome(deps: HostHomeDeps) {
  const { db, clock } = deps;
  const gate = createGate();
  const store = createDeferred(db);
  const calls = createCalls(deps, gate, store);
  const workers = createWorkerEnds(deps);
  let home: HomeClient | undefined;

  const services: Pick<HostlinkServices, 'deferred' | 'workers'> = {
    deferred: { flush: createFlush(deps, gate, store) },
    workers: { result: workers.result },
  };
  /** A call of this run that waits for the desktop and has no answer yet. */
  const parked = db.conn
    .prepare(
      `select d.state from deferred_home_calls d join tool_calls t on t.step_id = d.call_id
        where d.run_id = ? and t.status = 'running' order by d.state limit 1`,
    )
    .pluck();

  return {
    services,
    read: calls.read,
    begin: calls.begin,
    write: calls.write,
    park: calls.park,
    /** A tool of an MCP server or an integration that runs at the desktop (§5.20). */
    mcp: ({ runId, callId, tool, input, signal }: HomeCall, serverId: string): Promise<Reply> =>
      calls.park(
        { runId, signal },
        async (desktop, rootRunId, signal) => {
          const { taint, sources } = deps.provenance(runId);
          const { result } = await desktop.mcp.call(
            {
              ...{ rootRunId, runId, callId, serverId, tool, input },
              hostDecision: { verdict: 'allow', taint: taint === 'clean' ? [] : [...sources] },
            } as never,
            // It ends with the call here, whose time is the one of a question to a person.
            { signal },
          );
          return ReplySchema.parse(result);
        },
        (reply) => reply.status === 'failed' && reply.code === NOT_MADE,
      ),
    /** One value for a field of a page here. It comes over the link before this answer (§5.20). */
    fill: (
      { runId, callId, signal }: Pick<HomeCall, 'runId' | 'callId' | 'signal'>,
      asked: Pick<Fill, 'secretRef' | 'origin' | 'frameOrigin' | 'fields'>,
    ) =>
      calls.park(
        { runId, signal },
        (desktop, rootRunId, signal) =>
          desktop.vault.requestFill({ rootRunId, runId, callId, ...asked } as Fill, { signal }),
        (reply) => reply.status === 'denied' && reply.code === NOT_MADE,
      ),
    workerEnd: workers.ended,
    onFinished: workers.wake,
    /** Runs with each new link, before its first call. */
    onLink(channel: LinkChannel): void {
      home = linkClient(channel, desktopServesContract, { clock, gone: OFFLINE }).home;
      const link = gate.opened(home, channel);
      void channel.closed.then(() => {
        inBackground(deps.logger, 'calls of a lost link', calls.lost);
        gate.closed(link);
      });
    },
    onHello: () => gate.greeted(),
    /** Nobody can be asked now. */
    away: () => gate.reads() === undefined,
    /** This call went to the desktop before, or waits for it. */
    asked: (callId: string) => store.find(callId) !== undefined,
    inputOf: (callId: string): unknown => store.find(callId)?.input_json,
    /** The desktop of the newest link, for tests of what it accepts. */
    desktop: () => home,
    /** Whether a run that waits for its desktop still has to (L06 §4.2 `home`). */
    holds(runId: string, heldSince: number): boolean {
      if (clock.now() - heldSince >= deps.patienceMs()) return false;
      const state = parked.get(runId) as string | undefined;
      return state === undefined ? store.pending() >= MOST_PENDING : state === 'pending';
    },
  };
}
export type HostHome = ReturnType<typeof createHostHome>;
