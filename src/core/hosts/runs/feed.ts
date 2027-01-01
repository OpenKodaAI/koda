import type { RunHeader } from '@koda/contracts/link/hostlink-runs';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { publishEvent, writeInSlices, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import type { CoreSession } from '../link/ports';
import { page as retried } from '../link/steps';
import type { Dispatch } from './dispatch';
import type { HostWork } from './outbox';
import type { Owed } from './owed';
import type { HostRunsDeps, InstalledTemplate } from './ports';
import { addHostRun, hostRun, mirrorOfSession, patchHostRun } from './rows';

/**
 * The list of the runs of a host (L24b §4.6 rule 5, §5.16). It is read before anything else about
 * runs, so that every event, every amount and every question of a host finds its run here. A run
 * that this desktop cannot place gets no row, and nothing of it is taken afterwards.
 */

const TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);
const NO_MODEL = 'none:none';
const givenOf = ({ modelIds, homeGrants, runCapMicroUsd, capBasis }: InstalledTemplate) => ({
  ...{ model_ids: JSON.stringify(modelIds), home_grants: JSON.stringify(homeGrants) },
  ...{ run_cap_micro_usd: runCapMicroUsd, cap_basis: capBasis },
});

export function createFeed(
  deps: Pick<HostRunsDeps, 'db' | 'clock' | 'publisher' | 'sync' | 'mirrors' | 'installs'>,
  {
    owed,
    openedAs,
    work,
  }: { owed: Owed; openedAs: Dispatch['openedAs']; work: Pick<HostWork, 'deliver'> },
) {
  const { sync } = deps;

  function skip(tx: WriteTx, hostId: string, header: RunHeader): void {
    publishEvent(
      deps.publisher,
      tx,
      'host.home_denied',
      `host:${hostId}` as 'system',
      { hostId: hostId as `hst_${string}`, service: 'runs.after', reason: 'unknown_run' },
      { entityKind: 'host', entityId: hostId },
    );
    // One of a conversation that was deleted here before the host had answered. Any other run that
    // is unknown here goes on: it can be of a desktop that this one is an older copy of (§5.22).
    if (!owed.givenUp(hostId, tx).includes(header.runId)) return;
    owed.foundOut(tx, hostId, header.runId);
    if (mirrorOfSession(tx, hostId, header.hostSessionId)) return;
    owed.close(tx, hostId, { session: header.hostSessionId, delete: true });
    tx.afterCommit(() => work.deliver(hostId));
  }

  const sameAgent = (tx: WriteTx, runId: string, agentId: string) =>
    tx.conn.prepare('select agent_id from runs where id = ?').pluck().get(runId) === agentId;

  /**
   * A run that began inside one that is known: in the same session, or as a worker that its caller
   * started without a link (§5.32). Such a worker is the caller's own agent, or one that came with
   * the install of its automation.
   */
  function child(tx: WriteTx, hostId: string, header: RunHeader): boolean {
    const { runId, parentRunId, rootRunId, createdAt } = header;
    const parent = parentRunId === undefined ? undefined : hostRun(tx, parentRunId);
    const { kind } = header;
    if (kind !== 'sub' && kind !== 'worker') return false;
    if (!parentRunId || parent?.host_id !== hostId || parent.root_run_id !== rootRunId)
      return false;
    // The name of a run of this desktop, or of another host.
    if (tx.conn.prepare('select 1 from runs where id = ?').get(runId)) return false;
    const there = mirrorOfSession(tx, hostId, header.hostSessionId)?.id;
    const one = { runId, parentRunId, createdAt };
    let sessionId: string | undefined = parent.session_id;
    let as: InstalledTemplate | undefined;
    if (kind === 'sub') {
      if (there !== sessionId) return false;
      deps.mirrors.adopt(tx, one);
    } else {
      // Any other worker, and one in a session that has its own runs, began here.
      if (there !== undefined) return false;
      const { hostSessionId, agentId } = header;
      if (!sameAgent(tx, parentRunId, agentId)) {
        as = deps.installs.worker(hostId, rootRunId, agentId);
        if (!as) return false;
      }
      sessionId = deps.mirrors.adoptWorker(tx, {
        ...{ ...one, hostId, hostSessionId },
        ...(as ? { as: { agentId, modelId: as.modelIds[0] ?? NO_MODEL } } : {}),
      });
      if (!sessionId) return false;
    }
    const over = TERMINAL.has(header.state);
    const now = deps.clock.now();
    addHostRun(tx, {
      ...{ run_id: runId, host_id: hostId, session_id: sessionId, kind },
      root_run_id: rootRunId,
      // Another agent may ask for what was given to it, and for nothing of its caller.
      ...{ grants_run_id: as ? runId : parent.grants_run_id, input_json: null },
      ...{ state: over ? 'ended' : 'accepted', dispatched_at: now, created_at: now },
      ended_at: over ? now : null,
      ...(as ? { given: givenOf(as) } : {}),
    });
    return true;
  }

  /** A run that an installed automation began there. Its template says what it may ask for. */
  function installed(tx: WriteTx, hostId: string, header: RunHeader): boolean {
    const { runId, rootRunId, parentRunId, agentId, hostSessionId, createdAt } = header;
    if (!header.installId || rootRunId !== runId || parentRunId !== undefined) return false;
    if (tx.conn.prepare('select 1 from runs where id = ?').get(runId)) return false;
    const install = deps.installs.of(hostId, header.installId, agentId);
    if (!install) return false;
    const there = mirrorOfSession(tx, hostId, hostSessionId);
    const its = tx.conn.prepare('select automation_id from conversations where id = ?').pluck();
    // Such a run stays among those of its automation, whatever session the host names.
    if (there && its.get(there.conversation_id) !== install.automationId) return false;
    const sessionId = deps.mirrors.adoptInstalled(tx, {
      ...{ runId, agentId, hostId, hostSessionId, createdAt, sessionId: there?.id },
      ...{ automationId: install.automationId, modelId: install.modelIds[0] ?? NO_MODEL },
      instructionSource: header.instructionSource ?? 'external',
    });
    if (!sessionId) return false;
    const over = TERMINAL.has(header.state);
    const now = deps.clock.now();
    addHostRun(tx, {
      ...{ run_id: runId, host_id: hostId, session_id: sessionId, kind: 'autonomous' },
      ...{ root_run_id: runId, grants_run_id: runId, input_json: null },
      ...{ state: over ? 'ended' : 'accepted', dispatched_at: now, created_at: now },
      ended_at: over ? now : null,
      given: givenOf(install),
    });
    return true;
  }

  function place(tx: WriteTx, hostId: string, header: RunHeader): void {
    const row = hostRun(tx, header.runId);
    if (!row) {
      const began = header.kind === 'autonomous' ? installed : child;
      return began(tx, hostId, header) ? undefined : skip(tx, hostId, header);
    }
    // A run that was never sent, or that another host has.
    if (row.host_id !== hostId || row.state === 'outbox') return skip(tx, hostId, header);
    if (row.state !== 'dispatching' && row.state !== 'tombstoned') return;
    if (!openedAs(tx, row, header.hostSessionId) || row.state === 'tombstoned') return;
    // It took the run, and its answer was lost.
    patchHostRun(tx, row.run_id, { state: 'accepted', dispatched_at: deps.clock.now() });
  }

  /** Everything after the cursor, which moves with each run in the transaction that places it. */
  async function all({ hostId, call, signal }: CoreSession): Promise<void> {
    // Its turn can come after the link, and after the database of a Core that stops.
    const connected = () => {
      if (signal.aborted) throw new KodaError('host.offline');
    };
    for (;;) {
      connected();
      const after = sync.get(hostId).runs_cursor;
      const { runs, more } = await retried(() =>
        call.hostlink.runs.after({ after, limit: LINK_LIMITS.runsPage }),
      );
      connected();
      let last = after;
      for (const { runSeq } of runs) {
        if (runSeq <= last) throw new KodaError('rpc.invalid_input', { detail: 'run list' });
        last = runSeq;
      }
      if (more && last === after) throw new KodaError('rpc.invalid_input', { detail: 'run list' });
      if (last > after)
        await writeInSlices(
          deps,
          runs,
          (tx, header) => {
            place(tx, hostId, header);
            sync.set(tx, hostId, { runs_cursor: header.runSeq });
          },
          { before: connected },
        );
      if (!more) return;
    }
  }

  // Two readers of one page would each move the cursor.
  const turns = createKeyedMutex();
  return { read: (session: CoreSession) => turns.run(session.hostId, () => all(session)) };
}
export type Feed = ReturnType<typeof createFeed>;
