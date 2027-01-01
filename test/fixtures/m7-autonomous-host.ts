import type { WriteTx } from '../../src/core/db';
import type { EngineRuns } from '../../src/core/engine';
import { KodaError } from '../../src/core/kernel';
import type { HostsOwner } from '../../src/core/api/compose/m7-hosts';
import type { Kernel } from '../../src/core/api/compose/types';
import type {
  HomeAnswer,
  HomeTool,
  HostFacts,
  HostSeam,
  HostWork,
  Placement,
  Recorded,
} from '../../src/core/work/hosts';
import type { HostCore } from './m7-host-core';
import { mirrorRun, type Mirror } from './m7-host-mirror';
import { hostRecords, type HostRecords, type InstallRow } from './m7-host-records';

/**
 * The owner of hosts as M10 will be it, over a host in this process: the records of L24b on this
 * computer, a link that can be cut, and the reconnect sequence of L24b §5.28. A fault cuts the link
 * at one step of it, and a test stops either side there.
 */

export const HOST = 'hst_01KDVDNA0047C4FEZDQK8YZGKW';

export type Fault =
  /** The order left and never arrived. */
  | 'sent'
  /** The host applied it, and its answer is lost. */
  | 'applied'
  /** This computer stops inside the transaction of the answer. */
  | 'answer'
  /** After that transaction. */
  | 'answered'
  /** The runs are here, and the host was not told. */
  | 'runs';
export class LinkLost extends Error {}

export interface Provenance extends Partial<Omit<Recorded, 'recordedAt'>> {
  recordedAt?: number;
}

/** A write that the host kept (`deferred_home_calls`, L24b §2.7). */
interface Kept {
  callId: string;
  rootRunId: string;
  runId: string;
  tool: HomeTool;
  input: unknown;
  replay: Recorded;
}

interface Desk {
  k: Kernel;
  records: HostRecords;
  work: HostWork | null;
}

export function autonomousHost(core: HostCore, engine: () => EngineRuns) {
  const state = {
    linked: true,
    autonomous: true,
    webhookBase: 'https://host.example.com' as string | null,
    clockAhead: 0,
    leaseDays: 30 as number | null,
    runtime: true,
    model: true,
    paths: new Set<string>(),
    fault: null as Fault | null,
    /** A host that is full or missing something hands the run back (L24b §5.32). */
    takesRuns: true,
    kept: [] as Kept[],
    placed: [] as (Placement & { where: 'host' | 'desktop' })[],
    /** Runs that an agent there started by itself, for the next sync. */
    workers: [] as Mirror[],
    answers: [] as HomeAnswer[],
  };
  let desk: Desk | null = null;
  let serial = 0;
  const here = () => {
    if (!desk?.work) throw new Error('this computer is off');
    return { ...desk, work: desk.work };
  };
  const reach = (fault?: Fault) => {
    if (fault !== undefined && state.fault === fault) {
      state.fault = null;
      state.linked = false;
    }
    if (!state.linked) throw new LinkLost(fault);
  };

  const facts = (): HostFacts => ({
    id: HOST,
    name: 'studio',
    autonomous: state.autonomous,
    linked: state.linked,
    webhookBase: state.webhookBase,
    clockAhead: state.clockAhead,
  });

  function place(tx: WriteTx, placement: Placement): 'host' | 'desktop' {
    const where = placement.wanted === 'host' && state.takesRuns ? 'host' : 'desktop';
    state.placed.push({ ...placement, where });
    if (where === 'host') {
      tx.conn.prepare('update runs set host_id = ? where id = ?').run(HOST, placement.workerRunId);
      engine().transitions.apply(placement.workerRunId, 'dispatch', 'system', {}, tx);
    }
    return where;
  }

  const owner: HostsOwner = {
    seam(k): HostSeam {
      const records = hostRecords(k.db, () => k.clock.now());
      desk = { k, records, work: null };
      return {
        host: (id) => (id === HOST ? facts() : undefined),
        hasRuntime: () => state.runtime,
        reachesModel: () => state.model,
        hasPath(_host, path) {
          return state.linked
            ? Promise.resolve(state.paths.has(path))
            : Promise.reject(new KodaError('host.offline'));
        },
        installs: records.installs,
        runNow: (_host, id, cause) => core.runNow(id, cause),
        calls: records.calls,
        place,
        detach: () => undefined,
      };
    },
    bind(work) {
      if (desk) desk.work = work;
    },
  };

  /** §5.28 step 3 for one install. */
  async function reconcile(row: InstallRow): Promise<void> {
    const { k, records, work } = here();
    const { automation_id: automationId, id: install, generation, rev, desired } = row;
    const known = core.applied(automationId);
    const spec =
      desired !== 'removed' && (known?.install !== install || known.rev !== rev)
        ? work.spec(automationId)
        : undefined;
    k.db.write((tx) => {
      records.change(tx, install, { sent: 1 });
    });
    reach('sent');
    const { webhookPath, ...report } = await core.apply({
      automationId,
      install,
      generation,
      desired,
      rev,
      resumeAfter: row.resume_after,
      leaseDays: state.leaseDays,
      ...(spec ? { spec } : {}),
    });
    reach('applied');
    // What this computer may have changed while the host answered is owed again.
    const now = k.clock.now();
    k.db.write((tx) => {
      const current = records.newest(automationId);
      if (current?.id !== install || current.generation !== generation) return;
      const ran = tx.conn
        .prepare(
          "select max(started_at) from automation_runs where automation_id = ? and origin = 'host'",
        )
        .pluck()
        .get(automationId) as number | null;
      records.change(tx, install, {
        acked: generation,
        reconciled_at: now,
        last_run_at: ran,
        ...(desired === 'removed'
          ? { owed: 0, removed_at: now }
          : {
              rev_installed: rev,
              lease_until: state.leaseDays === null ? null : now + state.leaseDays * 86_400_000,
              observed: report.pausedReason === 'desktop' ? null : (report.pausedReason ?? null),
              observed_at: now,
              webhook_url: webhookPath === null ? null : `${state.webhookBase ?? ''}${webhookPath}`,
            }),
      });
      work.observed(tx, HOST, report);
      reach('answer');
    });
    reach('answered');
  }

  async function syncRuns(): Promise<void> {
    const { k, records, work } = here();
    const unsent = await core.unsent(HOST);
    k.db.write((tx) => {
      for (const { run } of unsent) if (run.runId) mirrorRun(k, tx, hostMirror(run.runId));
      for (const worker of state.workers.splice(0)) mirrorRun(k, tx, worker);
    });
    for (let i = 0; i < unsent.length; i += 2) work.runs(HOST, unsent.slice(i, i + 2));
    reach('runs');
    core.acknowledge(unsent.map(({ run }) => run.id));
    work.runsDone(HOST);
    k.db.write((tx) => {
      records.settle(tx, HOST, core.busy);
    });
  }

  function hostMirror(runId: string): Mirror {
    const row = core.x.h.db.conn
      .prepare(
        `select r.id as runId, r.session_id as sessionId, r.conversation_id as conversationId,
             r.agent_id as agentId, r.status, a.automation_id as automationId
           from runs r left join automation_runs a on a.run_id = r.id where r.id = ?`,
      )
      .get(runId) as Omit<Mirror, 'text'>;
    return { ...row, text: core.said(runId), at: here().k.clock.now() };
  }

  async function replay(): Promise<void> {
    const { work } = here();
    for (const call of [...state.kept]) {
      state.answers.push(await work.home.call({ hostId: HOST, ...call }));
      state.kept = state.kept.filter((kept) => kept !== call);
    }
  }

  return {
    id: HOST,
    core,
    owner,
    state,
    work: () => here().work,
    records: () => here().records,
    /** The link comes up: the sequence of L24b §5.28 and nothing out of its order. */
    async link(): Promise<void> {
      state.linked = true;
      const { k, records } = here();
      state.clockAhead = core.now() - k.clock.now();
      for (const row of records.open(HOST)) await reconcile(row);
      await syncRuns();
      await replay();
    },
    cut() {
      state.linked = false;
    },
    ids: () => here().k.ids,
    /** A run of the host that this computer knows already, in the state it has now. */
    mirror: (run: Mirror) => {
      const { k } = here();
      k.db.write((tx) => {
        mirrorRun(k, tx, run);
      });
      return run.runId;
    },
    /** A tool of a run there asks this computer, or keeps the write while it cannot. */
    async call(
      run: { runId: string; rootRunId?: string },
      tool: HomeTool,
      input: unknown,
      how: Provenance = {},
    ): Promise<HomeAnswer | { status: 'deferred' }> {
      const { runId, rootRunId = runId } = run;
      const callId = `call-${String((serial += 1))}`;
      const base = { callId, rootRunId, runId, tool, input };
      if (state.linked) return here().work.home.call({ hostId: HOST, ...base });
      state.kept.push({
        ...base,
        replay: {
          recordedAt: core.now(),
          taint: 'clean',
          sources: [],
          instructionSource: 'owner',
          unattended: true,
          mode: 'auto-edit',
          chainDepth: 0,
          waits: false,
          ...how,
        },
      });
      return { status: 'deferred' };
    },
    /** A run that this computer only has a copy of ended there. */
    settle(runId: string) {
      engine().transitions.apply(runId, 'final', 'system');
    },
    /** The agent there said its last word in a run that this computer gave to it. */
    finish(runId: string, text: string) {
      const { writer, transitions } = engine();
      const agentId = here()
        .k.db.conn.prepare('select agent_id from runs where id = ?')
        .pluck()
        .get(runId) as string;
      const messageId = writer.startAgentMessage(runId, agentId);
      writer.delta(messageId, 'text', text);
      writer.complete(messageId, 'complete');
      transitions.apply(runId, 'final', 'system');
    },
  };
}

export type AutonomousHost = ReturnType<typeof autonomousHost>;
