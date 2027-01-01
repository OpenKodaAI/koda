import * as z from 'zod';
import {
  ComputerSessionViewSchema,
  type ComputerSessionView,
} from '@koda/contracts/entities/computer';
import type { COMPUTER_DRIVERS } from '@koda/contracts/entities/computer-events';
import type { InputBackend } from '@koda/contracts/computer-driver';
import {
  COMPUTER_ACTION_CLASSES,
  type ComputerEndReason,
  type ComputerKind,
  type ComputerPause,
  type ComputerState,
} from '@koda/contracts/views/computer';
import type { Db, WriteTx } from '../../db';
import { toIso } from '../../kernel';

/** The table `computer_sessions` (L23 §2.2). */

const Grants = z.array(
  z.strictObject({
    class: z.enum(COMPUTER_ACTION_CLASSES),
    domain: z.string().max(253).optional(),
  }),
);
export type Grant = z.infer<typeof Grants>[number];
const Takeover = z.strictObject({
  reasonKey: z.string(),
  reason: z.string().optional(),
  url: z.string().optional(),
  requestedAt: z.string(),
  expiresAt: z.string(),
});

export interface SessionRow {
  id: string;
  kind: ComputerKind;
  run_id: string;
  session_id: string;
  agent_id: string;
  profile_id: string | null;
  display_id: string | null;
  host_id: string | null;
  driver: (typeof COMPUTER_DRIVERS)[number];
  input_backend: InputBackend | null;
  state: ComputerState;
  pause_cause: ComputerPause | null;
  takeover: string | null;
  end_reason: ComputerEndReason | null;
  ask_every_action: 0 | 1;
  grants: string;
  action_count: number;
  started_at: number;
  ended_at: number | null;
}
/** With the conversation of its run. */
export type StoredSession = SessionRow & { conversation_id: string };

export const grantsOf = (row: Pick<SessionRow, 'grants'>): Grant[] =>
  Grants.parse(JSON.parse(row.grants));

export function toView(row: StoredSession): ComputerSessionView {
  return ComputerSessionViewSchema.parse({
    id: row.id,
    kind: row.kind,
    state: row.state,
    agentId: row.agent_id,
    runId: row.run_id,
    conversationId: row.conversation_id,
    ...(row.profile_id ? { profileId: row.profile_id } : {}),
    ...(row.host_id ? { hostId: row.host_id } : {}),
    askEveryAction: row.ask_every_action === 1,
    actionCount: row.action_count,
    startedAt: toIso(row.started_at),
    ...(row.pause_cause ? { pausedBy: row.pause_cause } : {}),
    ...(row.takeover ? { takeover: Takeover.parse(JSON.parse(row.takeover)) } : {}),
    ...(row.ended_at === null ? {} : { endedAt: toIso(row.ended_at) }),
    ...(row.end_reason ? { endReason: row.end_reason } : {}),
  });
}

const SELECT = `SELECT s.*, r.conversation_id FROM computer_sessions s JOIN runs r ON r.id = s.run_id`;
/** Its log is the one of a host with a Core of its own, and so is the session (L06 §5.17). */
const THERE = `EXISTS (SELECT 1 FROM sessions o WHERE o.id = s.session_id AND o.sync_state IS NOT NULL)`;
export const SESSION_PAGE = 100;

export function sessionRows({ conn }: Db) {
  const one = conn.prepare<[string], StoredSession>(`${SELECT} WHERE s.id = ?`);
  const open = (which: string) =>
    conn.prepare<[], StoredSession>(
      `${SELECT} WHERE s.state <> 'ended' AND ${which} ORDER BY s.started_at DESC, s.id DESC`,
    );
  const [live, openThere] = [open(`NOT ${THERE}`), open(THERE)];
  const there = conn.prepare<[string]>(`${SELECT} WHERE s.id = ? AND ${THERE}`);
  const cut = conn.prepare<[string]>(
    `${SELECT} JOIN sessions o ON o.id = s.session_id WHERE s.id = ? AND o.sync_state = 'detached'`,
  );
  const screen = conn.prepare<[string], StoredSession>(
    `${SELECT} WHERE s.kind = 'desktop' AND s.state <> 'ended' AND s.host_id = ?`,
  );
  const desktop = conn.prepare<[], { id: string; run_id: string }>(
    `SELECT id, run_id FROM computer_sessions
      WHERE kind = 'desktop' AND state <> 'ended' AND host_id IS NULL`,
  );
  const page = conn.prepare<[Record<string, unknown>], StoredSession>(
    `${SELECT} JOIN conversations c ON c.id = r.conversation_id AND c.deleted_at IS NULL
      WHERE (@runId IS NULL OR s.run_id = @runId)
        AND (@conversationId IS NULL OR r.conversation_id = @conversationId)
        AND (@at IS NULL OR (s.started_at, s.id) < (@at, @id))
      ORDER BY s.started_at DESC, s.id DESC LIMIT ${SESSION_PAGE + 1}`,
  );
  return {
    get: (id: string) => one.get(id),
    /** Of this Core. */
    live: () => live.all(),
    /** Of the Cores of the hosts. */
    openThere: () => openThere.all(),
    isThere: (id: string) => there.get(id) !== undefined,
    /** The copy of its log belongs to this Core again (L24b §4.5). */
    isCut: (id: string) => cut.get(id) !== undefined,
    screenOf: (hostId: string) => screen.get(hostId),
    desktop: () => desktop.get(),
    page: (filter: {
      runId: string | null;
      conversationId: string | null;
      at: number | null;
      id: string | null;
    }) => page.all(filter),
    insert(
      tx: WriteTx,
      row: Omit<
        SessionRow,
        'pause_cause' | 'takeover' | 'end_reason' | 'grants' | 'action_count' | 'ended_at'
      >,
    ) {
      tx.conn
        .prepare(
          `INSERT INTO computer_sessions (id, kind, run_id, session_id, agent_id, profile_id,
             display_id, host_id, driver, input_backend, state, ask_every_action, started_at)
           VALUES (@id, @kind, @run_id, @session_id, @agent_id, @profile_id, @display_id, @host_id,
             @driver, @input_backend, @state, @ask_every_action, @started_at)`,
        )
        .run(row);
    },
    /** The columns that belong to a state change with it, as the checks of the table want. */
    move(
      tx: WriteTx,
      id: string,
      to: Pick<SessionRow, 'state' | 'pause_cause' | 'takeover' | 'end_reason' | 'ended_at'>,
    ) {
      tx.conn
        .prepare(
          `UPDATE computer_sessions SET state = @state, pause_cause = @pause_cause,
             takeover = @takeover, end_reason = @end_reason, ended_at = @ended_at WHERE id = @id`,
        )
        .run({ ...to, id });
    },
    counted(tx: WriteTx, id: string) {
      tx.conn
        .prepare('UPDATE computer_sessions SET action_count = action_count + 1 WHERE id = ?')
        .run(id);
    },
    askEveryAction(tx: WriteTx, id: string) {
      tx.conn
        .prepare("UPDATE computer_sessions SET ask_every_action = 1, grants = '[]' WHERE id = ?")
        .run(id);
    },
    grants(tx: WriteTx, id: string, grants: readonly Grant[]) {
      tx.conn
        .prepare('UPDATE computer_sessions SET grants = ? WHERE id = ? AND ask_every_action = 0')
        .run(JSON.stringify(grants), id);
    },
    display(tx: WriteTx, id: string, displayId: string) {
      tx.conn
        .prepare('UPDATE computer_sessions SET display_id = ? WHERE id = ?')
        .run(displayId, id);
    },
  };
}
export type SessionRows = ReturnType<typeof sessionRows>;
