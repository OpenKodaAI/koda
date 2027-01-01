import type { Id } from '@koda/contracts/ids';
import {
  createTestIdGenerator,
  KodaError,
  type IdGenerator,
  type KodaErrorCode,
} from '../../kernel';
import { attendedRun } from '../queue/check-run';
import { pageOfLog } from '../given/page';
import { startGivenRun } from '../given/start';
import { engineHarness, type HarnessDb } from '../runs/testing';
import { createSessionsService } from '../runs/service';
import { createMirrors } from '.';
import type { HostRuns, HostSend, MirrorCommand, MirrorRewound, PendingInput } from './ports';

/** Test-only: a desktop engine whose host is an engine of its own, joined by hand. */

export const HOST = 'hst_01J0000000000000000000000H';

interface Row extends HostSend {
  state: PendingInput['state'] | 'shown' | 'ended';
  code?: string;
}

/** `HostRuns` in memory. A test moves the rows as the outbox would. */
export function fakeHostRuns() {
  const rows: Row[] = [];
  const calls: unknown[][] = [];
  const state = {
    linked: true,
    mirrors: true,
    unsupported: new Set<MirrorCommand>(),
    refuseSend: false,
    refusal: undefined as KodaErrorCode | undefined,
    deleting: [] as string[],
    steers: true,
    /** What a steer fails with. The host may have taken it all the same. */
    loses: undefined as KodaErrorCode | undefined,
    rewound: undefined as MirrorRewound | undefined,
    goingBack: false,
    checkpoint: null as string | null,
  };
  const waits = (row: Row) => ['sending', 'waiting', 'failed'].includes(row.state);
  const port: HostRuns = {
    mirrors: () => state.mirrors,
    isSupported: (_host, command) => !state.unsupported.has(command),
    linked: () => state.linked,
    refusal: () => state.refusal,
    send(_tx, send) {
      if (state.refuseSend) throw new KodaError('host.offline');
      rows.push({ ...send, state: state.linked ? 'sending' : 'waiting' });
    },
    release: (_tx, runId) => rows.some((row) => row.runId === runId && row.state === 'waiting'),
    pendingInputs: (sessionId) =>
      rows
        .filter((row) => row.sessionId === sessionId && waits(row))
        .map(({ runId, hostId, input, state: at, code }) => ({
          runId,
          hostId,
          input,
          sentAt: 0,
          state: at as PendingInput['state'],
          ...(code ? { code } : {}),
        })),
    deleting: () => state.deleting,
    stop(_tx, runId) {
      calls.push(['stop', runId]);
      const row = rows.find((one) => one.runId === runId);
      if (row && waits(row)) {
        row.state = 'ended';
        return 'cancelled';
      }
      return row?.state === 'shown' ? 'asked' : 'over';
    },
    async control(runId, action) {
      calls.push([action, runId]);
    },
    async steer(runId, input) {
      calls.push(['steer', runId, input]);
      if (state.loses) throw new KodaError(state.loses);
      return state.steers;
    },
    async rewind(sessionId, input) {
      calls.push(['rewind', sessionId, input]);
      return state.rewound;
    },
    rewound: (_tx, sessionId) => void calls.push(['rewound', sessionId]),
    goingBack: () => state.goingBack,
    async checkpoint(sessionId, messageId) {
      calls.push(['checkpoint', sessionId, messageId]);
      return state.checkpoint;
    },
    delete(_tx, sessionId, messageId) {
      calls.push(['delete', sessionId, messageId]);
      const waiting = rows.filter((row) => row.input.messageId === messageId && waits(row));
      for (const row of waiting) row.state = 'ended';
      if (!waiting.length) state.deleting.push(messageId);
      return waiting.map((row) => row.runId);
    },
    async react(_session, messageId, reaction) {
      calls.push(['react', messageId, reaction]);
    },
    async continueQueue(sessionId) {
      calls.push(['continue', sessionId]);
    },
    closed: (_tx, sessionId, options) => void calls.push(['closed', sessionId, options]),
    shown(_tx, _session, messageId) {
      for (const row of rows) if (row.input.messageId === messageId) row.state = 'shown';
    },
    moved: (_tx, runId, to) => void calls.push(['moved', runId, to]),
    fell(_tx, runId, change) {
      calls.push(['fell', runId, change]);
      return true;
    },
  };
  return { port, rows, calls, state };
}

export function mirrorRig(desktopDb: HarnessDb, hostDb: HarnessDb) {
  const fake = fakeHostRuns();
  const desktop = engineHarness(desktopDb, { hosts: fake.port });
  // The agent has the same name on both sides. What comes later must not.
  let ids: IdGenerator = hostDb.ids;
  const host = engineHarness({
    ...hostDb,
    ids: { next: (prefix) => ids.next(prefix), ulid: () => ids.ulid() },
  });
  const { agentId } = desktop.addAgent('Ada', { taskLimit: 8 });
  const remote = host.addAgent('Ada', { taskLimit: 8 });
  ids = createTestIdGenerator(hostDb.clock, 7);
  const conversationId = desktop.extraConversation(agentId);
  const service = createSessionsService(desktop.core, (id) => desktop.conversations.get(id));
  desktop.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into hosts (id, name, kind, address, username, mode, namespace, created_at, updated_at)
         values (?, 'mac-mini', 'ssh', 'mini.local', 'dev', 'remote-core', ?, 0, 0)`,
      )
      .run(HOST, '01J0000000000000000000000H');
    tx.conn.prepare('update conversations set host_id = ?').run(HOST);
  });
  /** The host's session of each mirror. */
  const sessions = new Map<string, Id<'ses'>>();
  host.db.write((tx) =>
    tx.conn
      .prepare(
        `insert into conversations (id, kind, title, title_source, lead_agent_id, origin,
           created_at, updated_at) values (?, 'session', 'S', 'user', ?, 'user', 0, 0)`,
      )
      .run(conversationId, remote.agentId),
  );

  return {
    desktop,
    host,
    fake,
    service,
    /** The same commands on the host. */
    there: createSessionsService(host.core, (id) => host.conversations.get(id)),
    agentId,
    conversationId,
    mirrors: createMirrors(desktop.ctx),
    sessions,
    active: () =>
      desktop.db.conn
        .prepare("select * from sessions where conversation_id = ? and status = 'active'")
        .get(conversationId) as { id: string; sync_state: string; last_seq: number },
    say: (text: string, extra = {}) => desktop.send(conversationId, text, 'local-desktop', extra),
    /** The host takes a run that waits, as `runs.start` does. */
    accept(runId: string) {
      const row = fake.rows.find((one) => one.runId === runId);
      if (!row) throw new KodaError('run.not_found');
      const { sessionId } = host.db.write((tx) =>
        startGivenRun(host.ctx, tx, {
          ...attendedRun('user', 'local-desktop'),
          runId: runId as Id<'run'>,
          conversationId,
          agentId: remote.agentId,
          sessionId: sessions.get(row.sessionId) ?? null,
          input: row.input,
          nextOrd: 1,
          taint: [],
        }),
      );
      sessions.set(row.sessionId, sessionId);
      return sessionId;
    },
    /** What the host has written into its log since then. */
    page(mirrorId: string, after = desktop.core.log.lastSeq(mirrorId)) {
      const session = sessions.get(mirrorId);
      if (!session) throw new KodaError('session.not_found');
      const page = pageOfLog(
        host.core.log,
        session,
        { after, limit: 500 },
        {
          files: () => [],
          artifacts: () => [],
        },
      );
      return { sessionId: mirrorId, hostId: HOST, events: page.events, skipped: page.skipped };
    },
  };
}

export type MirrorRig = ReturnType<typeof mirrorRig>;
