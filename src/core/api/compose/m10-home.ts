import { open } from 'node:fs/promises';
import type { HostServices } from '@koda/contracts/rpc/connection-service';
import type { WriteTx } from '../../db';
import type { EngineRuns } from '../../engine';
import {
  createDelegations,
  createHomeCalls,
  createHostHome,
  pruneHostRuns,
  type HomeOwners,
  type HomeReply,
  type IsOver,
} from '../../hosts';
import { inBackground, KodaError } from '../../kernel';
import type { createKnowledge } from '../../knowledge';
import type { MemoryModule } from '../../memory';
import type { ProviderNet, Providers } from '../../providers';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import type { MirroredFiles } from '../../uploads';
import type { HomeAnswer, HostWork } from '../../work/hosts';
import { late } from './late';
import type { M3Area } from './m3';
import { homeFills } from './m10-computer-fill';
import { homeMcp, type HomeMcpParts } from './m10-home-mcp';
import { homeSeam } from './m10-home-seam';
import type { HostMirror } from './m10-host-mirror';
import type { HostLinks } from './m10-hosts';
import type { HostsOwner } from './m7-hosts';
import type { Kernel } from './types';

/** The home services of this desktop for the runs on its hosts (L24b §5.19, §5.32). */

const DAY = 24 * 3_600_000;
const READ_MS = 30_000;
/** As many as the context of a run here gets (L11 §5.5, L13 §5.6). */
const RECALLED = 5;
const INJECTED = 6;

export interface HomeParts {
  links: HostLinks;
  mirrored: ReturnType<HostMirror['build']>;
  engine: EngineRuns;
  m3: M3Area;
  storage: Pick<Storage, 'blobs'>;
  files: Pick<MirroredFiles, 'holds'>;
  memory: Pick<MemoryModule, 'recall'>;
  knowledge: Pick<ReturnType<typeof createKnowledge>, 'begin'>;
  dynamic: HomeMcpParts['dynamic'];
  redactor: HomeMcpParts['redactor'];
  directory: Pick<Providers['directory'], 'model' | 'connection' | 'credentials'>;
  net: Pick<ProviderNet, 'keyOrigin' | 'checkBaseUrl'>;
  secrets: Pick<Secrets, 'store'>;
}

/** What the tool on the host makes of an answer is there. Here nothing of a refusal is lost. */
function replyOf(answer: HomeAnswer): HomeReply {
  switch (answer.status) {
    case 'done':
    case 'pending_approval':
      return answer;
    case 'worker':
      return { status: 'worker', workerRunId: answer.workerRunId, where: answer.where };
    case 'refused': {
      const { code, params } = answer;
      return { status: 'failed', code, ...(params ? { params } : {}) };
    }
    case 'needs_user':
      // It only needs a yes, and a person sees that here (R4983).
      if (answer.code === undefined) return { status: 'pending_approval', output: null };
      return { status: 'failed', code: answer.code };
    case 'discarded':
      return { status: 'failed', code: 'guardrail.denied' };
  }
}

async function piece(blobs: Storage['blobs'], id: string, offset: number, length: number) {
  const info = blobs.info(id);
  if (info?.status !== 'ok') throw new KodaError('blob.not_found', { params: { id } });
  if (offset > info.sizeBytes) throw new KodaError('blob.range_invalid');
  const file = await open(blobs.pathOf(id), 'r');
  try {
    const chunk = new Uint8Array(Math.min(length, info.sizeBytes - offset));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
    return { chunk: chunk.subarray(0, bytesRead), final: offset + bytesRead >= info.sizeBytes };
  } finally {
    await file.close();
  }
}

export function desktopHome(k: Kernel, parts: HomeParts) {
  const { links, engine, m3, mirrored, storage } = parts;
  const { conn } = k.db;
  const work = late<HostWork>('work for hosts');
  const logger = k.logger.child({ module: 'host-home' });
  const { killSwitch, approvals } = m3.safety;
  /** Of this desktop, or of the host itself: a device can engage that one (§5.18.1). */
  const killed = (hostId: string) => killSwitch.isEngaged() || links.ownSwitch.get().of(hostId);
  const calls = createHomeCalls({ db: k.db, clock: k.clock, publisher: k, killed });
  const mcp = homeMcp(k, parts, calls);
  const fills = homeFills(
    k,
    {
      ...{ m3, redactor: parts.redactor, store: parts.secrets.store, cores: links.cores },
      hostName: (hostId) => links.rows.find(hostId)?.name ?? hostId,
    },
    calls,
  );
  const known = conn.prepare('select 1 from runs where id = ?');
  const delegations = createDelegations({
    ...{ db: k.db, clock: k.clock, cores: links.cores, logger },
    workers: {
      result: (id) =>
        known.get(id) ? work.get().home.workerResult(id) : { output: null, failed: true },
      stop: (tx, id) => engine.stopIn(tx, id, 'system'),
      detach: (tx, id) => engine.channels.asked.detach(tx, id),
    },
  });

  const skill = conn.prepare(
    `select s.id, r.root_run_id as rootRunId from skills s
       left join skill_versions v on v.skill_id = s.id and v.version = 1 and v.author = 'agent'
       left join runs r on r.id = v.run_id
      where s.name = ? and s.state <> 'deleted' and (s.agent_id = ? or s.agent_id is null)
      order by s.agent_id is null limit 1`,
  );
  const routine = conn.prepare(
    `select r.root_run_id as rootRunId from automations a left join runs r on r.id = a.author_run_id
      where a.id = ?`,
  );
  const source = conn.prepare('select instruction_source from runs where id = ?').pluck();
  type Made = { rootRunId: string | null };

  const owners: HomeOwners = {
    write: async (call) => replyOf(await work.get().home.call(call)),
    async read(run, tool, input, signal) {
      const spec = m3.tools.registry.spec(tool);
      const parsed = spec?.input.safeParse(input);
      if (!spec) throw new KodaError('tool.unavailable');
      if (!parsed?.success) throw new KodaError('rpc.invalid_input');
      const { runId, sessionId, agentId } = run;
      const scope = { ...run, cwd: null };
      const { output, untrusted, text } = await spec.execute(parsed.data, {
        ...{ runId, sessionId, agentId, stepId: runId, clock: k.clock },
        scope: scope as never,
        signal: signal ?? AbortSignal.timeout(READ_MS),
        emitOutput: () => undefined,
      });
      return { output: output ?? text, untrusted: !!untrusted, level: untrusted?.level };
    },
    async begin({ runId, agentId }, from, query, signal) {
      if (from === 'memory') {
        const items = await parts.memory.recall(agentId, query, RECALLED, signal, { runId });
        // It is wrapped already, and what it does to the session here is written down.
        const isTainted = items.some(({ tainted, reviewedAt }) => tainted && reviewedAt === null);
        return {
          output: { items: items.map(({ kind, title, content }) => ({ kind, title, content })) },
          ...{ untrusted: isTainted, level: isTainted ? 'tainted' : undefined },
        };
      }
      const external = source.get(runId) === 'external';
      const asked = { agentId, runId, query, limit: INJECTED, external };
      const { snippets, tainted } = await parts.knowledge.begin({
        ...asked,
        ...(signal ? { signal } : {}),
      });
      return {
        output: { items: snippets.map(({ ref, text }) => ({ ref, text })) },
        untrusted: snippets.length > 0,
        level: tainted ? 'tainted' : 'exposed',
      };
    },
    mcp: mcp.call,
    fill: fills.call,
    skill: (agentId, name) => skill.get(name, agentId) as ({ id: string } & Made) | undefined,
    routine: (id) => routine.get(id) as Made | undefined,
    given: parts.files.holds,
    bytes: (blobId, offset, length) => piece(storage.blobs, blobId, offset, length),
  };
  const home = createHostHome({
    ...{ db: k.db, clock: k.clock, logger, publisher: k, cores: links.cores },
    ...{ sync: links.cores.sync, headers: mirrored.headers, owners, forget: calls.forget },
    killed,
    answered(hostId, callId) {
      const row = calls.find(hostId, callId);
      return row !== undefined && row.outcome !== 'pending_approval';
    },
    probed: (hostId) => links.rows.find(hostId)?.capabilities?.folders != null,
  });
  links.cores.serveHome(home.serve);
  function end(
    tx: WriteTx,
    ended: IsOver,
    stopped: boolean,
    reason: 'run_stopped' | 'kill_switch',
  ) {
    const cancel = (id: string) => void approvals.cancelHostCall(tx, id, reason);
    mcp.over(tx, ended, cancel);
    fills.over(tx, ended, cancel);
    if (stopped) calls.stopped(tx, ended, cancel);
  }
  // The workers of a run that was stopped are over with it. A normal end leaves theirs alone.
  mirrored.onOver((tx, id, stopped) =>
    end(tx, (run) => run.runId === id || (stopped && run.rootRunId === id), stopped, 'run_stopped'),
  );
  mirrored.onHalted((tx, id) => end(tx, ({ hostId }) => hostId === id, true, 'kill_switch'));

  const approval = conn.prepare('select state, answer from approvals where id = ?');
  const stateOf = (id: string) => {
    const row = approval.get(id) as { state: string; answer: string | null } | undefined;
    if (row?.state === 'pending') return 'pending' as const;
    const yes = row?.state === 'answered' && row.answer !== 'deny';
    return yes ? ('allowed' as const) : ('ended' as const);
  };
  const waiting = conn
    .prepare("select 1 from host_home_calls where outcome = 'pending_approval' limit 1")
    .pluck();
  /** What ended since the last look: workers here, and approvals that calls wait for. */
  function look(): void {
    delegations.look();
    if (!waiting.get()) return;
    k.db.write((tx) => calls.settle(tx, stateOf));
    mcp.look(stateOf);
    fills.look(stateOf);
  }
  let off = () => {};
  let cancel = () => {};
  function prune(): void {
    cancel = k.clock.setTimer(DAY, prune);
    inBackground(k.logger, 'old runs of hosts', () =>
      k.db.write((tx) => pruneHostRuns(tx, k.clock.now(), calls.forgetRun)),
    );
  }

  const owner: HostsOwner = {
    seam: () =>
      homeSeam(k, links, {
        ...{ calls, delegations: () => delegations, installs: mirrored.installs },
        ...{ directory: parts.directory, net: parts.net },
      }),
    bind(made) {
      work.set(made);
      mirrored.installs.bind(made);
    },
  };
  return {
    owner,
    start(): void {
      mcp.recover();
      fills.recover();
      let looking = false;
      off = k.bus.on('feed.appended', () => {
        // Its own writes are in the feed as well.
        if (looking) return;
        looking = true;
        try {
          look();
        } finally {
          looking = false;
        }
      });
      look();
      // Safe mode arms no timers (L01 §5.3).
      if (!k.config.safeMode) prune();
    },
    stop(): void {
      off();
      cancel();
    },
    /** "Apply now", "Run it now" and "Discard" (L24b §3.1). */
    async resolveDeferred(
      ...[{ hostId, callId, action }, caller]: Parameters<
        NonNullable<NonNullable<HostServices['hosts']>['resolveDeferred']>
      >
    ) {
      await work.get().home.resolve(hostId, callId, action, caller.principal);
      return {
        value: { outcome: action === 'apply' ? ('applied' as const) : ('discarded' as const) },
        changeSeq: k.feed.head(),
      };
    },
  };
}
export type DesktopHome = ReturnType<typeof desktopHome>;
