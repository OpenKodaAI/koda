import type { AutomationDraft } from '@koda/contracts/entities/automations';
import {
  createEventCursors,
  createEventStore,
  createWorkEvents,
  type ChangeFeed,
  type Db,
  type WriteTx,
} from '../../db';
import { createDomainBus } from '../../kernel';
import type { testKernel } from '../../kernel/testing';
import { createListener, type HookRequest, type HookResponse } from '../listener';
import { createAutomations } from './automations';
import type {
  AgentFacts,
  AutomationEngine,
  AutomationSettings,
  AutomationsDeps,
  PrecheckResult,
  RunFacts,
  RunRequest,
} from './ports';
import type { AutomationRow, RunRow } from './rows';

type TestDb = ReturnType<typeof testKernel> & { db: Db; feed: ChangeFeed; close(): void };

/** Automations over a real database, a fake clock and an engine that does what a test says. */

export const HOUR = 3_600_000;
export const MINUTE = 60_000;
/** The person at this computer. */
export const OWNER = { principal: 'local-desktop', clientId: 'test' } as const;

type Start = RunRequest & { conversationId: string; runId: string; external: boolean };

/** A test file hands in its `migratedTestDb()`: only a test may import it. */
const TEST_EVENTS: AutomationsDeps['events'] = {
  knows: (source) => source === 'test',
  fields: () => ['assignee'],
};

export function automationHarness(base: TestDb, known = TEST_EVENTS) {
  const { db, ids, feed, bus, logger } = base;
  /** The wall clock can be set while the timers run on, as on a real computer. */
  let offset = 0;
  const clock = {
    now: () => base.clock.now() + offset,
    monotonic: () => base.clock.monotonic(),
    zone: () => base.clock.zone(),
    setTimer: (ms: number, fn: () => void) => base.clock.setTimer(ms, fn),
  };
  const events = createEventStore({ db, clock, ids });
  const publisher = { events, domainBus: createDomainBus() };
  const agents = new Map<string, AgentFacts>();
  const settings = { maxRunsPerHour: 100, autoPauseAfter: 5, wakeToRun: false, unattended: 1_800 };
  const state = {
    killed: false,
    /** Whether the system lets Koda set its wake timer. */
    takesWakes: true,
    /** Refuses or skips the next start. */
    refuse: null as Awaited<ReturnType<AutomationEngine['start']>> | null,
    precheck: { kind: 'exit', code: 0, stdout: '' } as PrecheckResult,
    ready: true,
    prechecks: 0,
    connected: new Set<string>(),
    /** Runs while a payload is on its way to the disk. */
    storing: null as (() => unknown) | null,
    imported: [] as { id: string; agentId: string; routines: unknown[] }[],
    /** A precheck that only ends when it is stopped. */
    hang: false,
  };
  const starts: Start[] = [];
  const finals = new Map<string, string>();
  const wakes: (number | null)[] = [];
  const deliveries: { conversationId: string; messageId: string; tainted: boolean }[] = [];
  const secrets = new Map<string, string>();
  const blobs = new Map<string, string>();
  const shares: { id: string; runId: string }[] = [];

  function addAgent(name = 'Ada'): string {
    const id = ids.next('agt');
    db.write(({ conn }) =>
      conn
        .prepare(
          `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
             output_dir, sort_key, created_at, updated_at)
           values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
        )
        .run(id, name, id),
    );
    agents.set(id, { name, state: 'active', maxRunSeconds: null });
    return id;
  }

  function addConversation(
    tx: WriteTx,
    agentId: string,
    automationId: string | null = null,
    hostId: string | null = null,
  ) {
    const id = ids.next('cnv');
    tx.conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, automation_id, host_id, created_at, updated_at)
         values (?, 'session', 'x', ?, ?, ?, 0, 0)`,
      )
      .run(id, agentId, automationId, hostId);
    return id;
  }

  function begin(tx: WriteTx, request: RunRequest, conversationId: string, external: boolean) {
    if (state.refuse) {
      const answer = state.refuse;
      state.refuse = null;
      return answer;
    }
    const sessionId = ids.next('ses');
    const runId = ids.next('run');
    tx.conn
      .prepare("update sessions set status = 'closed' where conversation_id = ?")
      .run(conversationId);
    tx.conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values (?, ?, 'new', 'empty', 0)`,
      )
      .run(sessionId, conversationId);
    tx.conn
      .prepare(
        `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
           initiating_principal, queue_ord, runtime, model_id, provider_connection_id, effort,
           permission_mode, root_run_id, queued_at, updated_at)
         values (?, ?, ?, ?, 'running', ?, ?, 1, 'native', 'm', 'p', 'low', 'ask', ?, ?, ?)`,
      )
      .run(
        runId,
        sessionId,
        conversationId,
        request.agentId,
        request.trigger,
        request.principal,
        runId,
        clock.now(),
        clock.now(),
      );
    starts.push({ ...request, conversationId, runId, external });
    return { status: 'started', runId, sessionId, conversationId } as const;
  }

  const engine: AutomationEngine = {
    ready: () => state.ready,
    start: (tx, request) => begin(tx, request, request.conversationId, false),
    startExternal: (tx, request) =>
      begin(tx, request, addConversation(tx, request.agentId, request.automationId), true),
    facts(runId) {
      const row = db.conn
        .prepare(
          'select status, hold_reason, coalesce(held_since, updated_at) as since, error_code from runs where id = ?',
        )
        .get(runId) as
        | {
            status: RunFacts['status'];
            hold_reason: string | null;
            since: number;
            error_code: string | null;
          }
        | undefined;
      return (
        row && {
          status: row.status,
          holdReason: row.hold_reason,
          since: row.since,
          error: row.error_code === null ? null : ({ code: row.error_code } as RunFacts['error']),
          tainted: false,
        }
      );
    },
    final(runId) {
      const text = finals.get(runId);
      return text === undefined ? null : { messageId: `msg_${runId}`, text };
    },
    stop(runId, _principal, tx) {
      const cancel =
        "update runs set status = 'cancelled', hold_reason = null, held_since = null where id = ?";
      tx.conn.prepare(cancel).run(runId);
    },
    open: (tx, { automationId, agentId, hostId }) =>
      addConversation(tx, agentId, automationId, hostId),
    setModel: () => undefined,
    dm: (tx, agentId) => addConversation(tx, agentId),
    conversationOf: () => null,
    canReceive: () => true,
    releaseThreads: () => undefined,
    sweep: () => undefined,
    deliver(_tx, input) {
      deliveries.push(input);
      return { status: 'posted', messageId: input.messageId };
    },
  };

  /** One network listener per harness, without a network. */
  let handler: ((request: HookRequest) => Promise<HookResponse>) | undefined;
  const taken = new Set<number>();
  let baseUrl: () => string | null = () => null;
  const relay = { base: null as string | null };
  const failures: { code: string; port: number }[] = [];
  let bodyReads = 0;

  function request(path: string, headers: Record<string, string>, body: string, method = 'POST') {
    const bytes = Buffer.from(body);
    if (!handler) throw new Error('nobody listens');
    return handler({
      method,
      path,
      headers: { 'content-type': 'application/json', ...headers },
      read(limit) {
        bodyReads += 1;
        return Promise.resolve(bytes.length > limit ? null : new Uint8Array(bytes));
      },
    });
  }

  function boot() {
    const readers: AutomationSettings = {
      maxRunsPerHour: () => settings.maxRunsPerHour,
      autoPauseAfter: () => settings.autoPauseAfter,
      wakeToRun: () => settings.wakeToRun,
      unattendedSeconds: () => settings.unattended,
    };
    const workEvents = createWorkEvents({
      db,
      clock,
      cursors: createEventCursors(base),
      onFeedAppended: (fn) => bus.on('feed.appended', () => fn()),
      warn: (message, fields) => logger.warn(message, fields),
    });
    const listener = createListener({
      listen(port, handle) {
        if (taken.has(port)) return Promise.resolve(null);
        handler = handle;
        return Promise.resolve({
          port,
          async post(path, headers, body) {
            return (await request(path, headers, body)).status;
          },
          close() {
            handler = undefined;
            return Promise.resolve();
          },
        });
      },
      settings: { port: () => 47_823, baseUrl: () => baseUrl(), relayBase: () => relay.base },
      failed: (failure) => void failures.push(failure),
    });
    const automations = createAutomations({
      db,
      clock,
      ids,
      feed,
      publisher,
      logger,
      settings: readers,
      agents: { get: (id) => agents.get(id) },
      accounts: { connected: (id) => state.connected.has(id) },
      events: known,
      killSwitch: { isEngaged: () => state.killed },
      engine,
      secrets: {
        create(id) {
          const ref = `secret://${ids.next('sec')}`;
          secrets.set(ref, `whsec_${Buffer.from(id.padEnd(32)).toString('base64')}`);
          return Promise.resolve(ref);
        },
        read(ref) {
          return secrets.get(ref) ?? '';
        },
        reveal: (ref) => Promise.resolve(secrets.get(ref) ?? ''),
        rotate(ref) {
          secrets.set(ref, `whsec_${Buffer.from(ids.ulid().padEnd(32)).toString('base64')}`);
          return Promise.resolve();
        },
        health: (ref) => (secrets.has(ref) ? 'ok' : 'missing'),
        claim: (_tx, formId) => formId,
        remove: () => undefined,
      },
      payloads: {
        async put(id, json, bind) {
          blobs.set(id, json);
          await state.storing?.();
          db.write((tx) => bind(tx, id));
        },
        read: (id) => Promise.resolve(blobs.get(id) ?? null),
        share: (_tx, id, runId) => void shares.push({ id, runId }),
        drop: (_tx, id) => void blobs.delete(id),
      },
      precheck({ signal }) {
        state.prechecks += 1;
        if (!state.hang) return Promise.resolve(state.precheck);
        return new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve({ kind: 'failed' })),
        );
      },
      cost: () => ({ tokens: null, billedUsd: null, equivalentUsd: null }),
      wake(at) {
        wakes.push(at);
        return Promise.resolve(state.takesWakes);
      },
      listener,
      untrusted: (text, source) => `<untrusted ${source}>${text}</untrusted>`,
      turnedOn: () => undefined,
      token: () => ids.ulid().padEnd(43, 'x'),
      workEvents,
      imports: {
        lists: () => state.imported,
        keep: (_tx, id, routines) => {
          const list = state.imported.find((item) => item.id === id);
          if (list) list.routines = [...routines];
        },
      },
    });
    automations.start();
    workEvents.start();
    return { ...automations, workEvents, listener };
  }

  let current = boot();
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) {
      await current.idle();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  const h = {
    ...base,
    publisher,
    engine,
    agents,
    settings,
    state,
    starts,
    finals,
    wakes,
    deliveries,
    secrets,
    blobs,
    shares,
    taken,
    failures,
    /** The address at a relay. */
    relay,
    /** A tunnel to the listener. */
    setBaseUrl(read: () => string | null) {
      baseUrl = read;
    },
    addAgent,
    addConversation,
    request,
    flush,
    turn: () => new Promise((resolve) => setImmediate(resolve)),
    bodyReads: () => bodyReads,
    get service() {
      return current.service.automations;
    },
    get routines() {
      return current.service.routines;
    },
    get automations() {
      return current;
    },
    now: clock.now,
    jump(ms: number) {
      offset += ms;
    },
    /** A second Core object over the same database, as a race would have it. */
    boot,
    async down() {
      current.workEvents.stop();
      await current.stop();
    },
    async up() {
      current = boot();
      await flush();
    },
    async restart() {
      await h.down();
      await h.up();
    },
    async schedule(
      agentId: string,
      cron: string,
      patch: Partial<AutomationDraft> & { trigger?: never; on?: Record<string, unknown> } = {},
    ): Promise<string> {
      const { on, ...draft } = patch;
      const made = await current.service.automations.create(
        {
          name: 'Digest',
          agentId,
          prompt: 'Write the digest',
          trigger: { kind: 'schedule', cron, tz: 'UTC', ...on },
          ...draft,
        } as AutomationDraft,
        OWNER,
      );
      await flush();
      return made.value.id;
    },
    async webhook(agentId: string, on: Record<string, unknown> = {}): Promise<string> {
      const made = await current.service.automations.create(
        {
          name: 'Hook',
          agentId,
          prompt: 'Handle it',
          trigger: { kind: 'webhook', ...on },
        } as AutomationDraft,
        OWNER,
      );
      await flush();
      return made.value.id;
    },
    row: (id: string) =>
      db.conn
        .prepare<[string], AutomationRow>('select * from automations where id = ?')
        .get(id) as AutomationRow,
    runs: (id: string) =>
      db.conn
        .prepare<[string], RunRow>(
          'select * from automation_runs where automation_id = ? order by rowid',
        )
        .all(id),
    /** Ends the L06 run that was started last, or `runId`. */
    async end(
      result: { text?: string; status?: RunFacts['status']; code?: string } = {},
      runId = starts.at(-1)?.runId ?? '',
    ) {
      const { text = 'Done', status = 'completed', code } = result;
      if (status === 'completed') finals.set(runId, text);
      db.write((tx) => {
        tx.conn
          .prepare('update runs set status = ?, error_code = ?, updated_at = ? where id = ?')
          .run(status, code ?? null, clock.now(), runId);
      });
      current.runChanged(runId);
      await flush();
    },
    async hold(status: RunFacts['status'], reason: string | null = null) {
      const runId = starts.at(-1)?.runId ?? '';
      db.write((tx) => {
        tx.conn
          .prepare(
            'update runs set status = ?, hold_reason = ?, held_since = ?, updated_at = ? where id = ?',
          )
          .run(status, reason, status === 'held' ? clock.now() : null, clock.now(), runId);
      });
      current.runChanged(runId);
      await flush();
    },
    /** Lets time pass in steps small enough for the timers of the scheduler. */
    async pass(ms: number, step = MINUTE) {
      for (let left = ms; left > 0; left -= step) {
        base.clock.advance(Math.min(step, left));
        await flush();
      }
    },
    eventsNamed: (name: string) =>
      (
        db.conn
          .prepare('select payload from events where name = ? order by seq')
          .pluck()
          .all(name) as string[]
      ).map((payload) => JSON.parse(payload) as Record<string, unknown>),
  };
  return h;
}

export type AutomationHarness = ReturnType<typeof automationHarness>;
