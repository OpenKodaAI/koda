import type { ComputerSessionView } from '@koda/contracts/entities/computer';
import { COMPUTER_EVENT_PAYLOADS } from '@koda/contracts/entities/computer-events';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, WriteTx } from '../../db';
import { KodaError, toIso } from '../../kernel';
import type { Blobs } from '../../storage';
import { countFrames, FRAME_OWNER } from '../frames/store';
import type { SessionRecords } from './ports';
import { sessionRows, toView, type SessionRow, type StoredSession } from './rows';

/**
 * The sessions of the Core of a host, as this desktop has them (L23 §5.11). The host decides about
 * them and its log says what became of them, so nothing here acts. The rows let the chat, the inbox
 * and the status name a session there as they name one of this computer.
 */

type Card = Extract<MessageBlockEntity, { type: 'computer' }>;

export interface MirroredRun {
  hostId: string;
  sessionId: string;
  runId: string;
  agentId: string;
}
export interface MirroredNews {
  type: string;
  payload: Record<string, unknown>;
  /** By the clock of the host. */
  at: number;
  principal: Principal;
}

type News =
  | 'computer.session_started'
  | 'computer.session_ended'
  | 'computer.takeover_requested'
  | 'computer.takeover_ended';
type State = Parameters<ReturnType<typeof sessionRows>['move']>[2];
const NOTHING = { pause_cause: null, takeover: null, end_reason: null, ended_at: null };

export function createMirroredSessions(deps: {
  db: Db;
  feed: Pick<ChangeFeed, 'append'>;
  blobs: Pick<Blobs, 'addRef'>;
  /** The news of L18 with the host as their origin. */
  publish(
    tx: WriteTx,
    from: Pick<MirroredRun, 'hostId' | 'runId'>,
    name: News,
    by: Principal,
    payload: Readonly<Record<string, string>>,
  ): void;
  show: SessionRecords['show'];
  takeOverMinutes(): number;
}) {
  const rows = sessionRows(deps.db);
  const watchers = new Map<string, Set<() => void>>();
  /** The sessions there whose actions name this picture. */
  const shows = deps.db.conn.prepare<[{ blobId: string }], { id: string; hostId: string }>(
    `SELECT DISTINCT c.id, c.host_id AS hostId
       FROM computer_sessions c JOIN sessions o ON o.id = c.session_id
       JOIN session_events e ON e.session_id = c.session_id AND e.type = 'computer.action'
      WHERE o.sync_state IN ('live', 'behind') AND e.payload ->> 'computerSessionId' = c.id
        AND @blobId IN (e.payload ->> 'beforeFrame', e.payload ->> 'afterFrame')
        AND NOT EXISTS (SELECT 1 FROM blob_refs r
          WHERE r.blob_id = @blobId AND r.owner_kind = '${FRAME_OWNER}' AND r.owner_id = c.id)`,
  );

  function changed(tx: WriteTx, id: string) {
    deps.feed.append(tx, [{ topic: 'computer', entityId: id, op: 'upsert' }]);
    tx.afterCommit(() => {
      const waiting = [...(watchers.get(id) ?? [])];
      if (rows.get(id)?.state === 'ended') watchers.delete(id);
      for (const wake of waiting) wake();
    });
  }

  function move(tx: WriteTx, row: SessionRow, to: State) {
    // What is over stays over, also when a host says something else later.
    if (row.state === 'ended') return;
    rows.move(tx, row.id, to);
    changed(tx, row.id);
  }

  function started(tx: WriteTx, from: MirroredRun, { payload, at, principal }: MirroredNews) {
    const event = COMPUTER_EVENT_PAYLOADS['computer.started'].parse(payload);
    const { computerSessionId: id, kind, driver } = event;
    if (rows.get(id)) return;
    const desktop = kind === 'desktop';
    const before = desktop ? rows.screenOf(from.hostId) : undefined;
    // A host has one screen session at a time. The end of the one before it got lost there.
    if (before) over(tx, before, at, 'failed');
    rows.insert(tx, {
      ...{ id, kind, driver, run_id: from.runId, session_id: from.sessionId },
      // The profile and its rows are on the host.
      ...{ agent_id: from.agentId, profile_id: null, host_id: from.hostId },
      display_id: desktop ? (event.display?.id ?? null) : null,
      input_backend: desktop ? (event.backend ?? null) : null,
      ...{ state: 'active', ask_every_action: 0, started_at: at },
    });
    const news = { computerSessionId: id, runId: from.runId, kind, agentId: from.agentId };
    deps.publish(tx, from, 'computer.session_started', principal, news);
    changed(tx, id);
  }

  function over(
    tx: WriteTx,
    row: SessionRow,
    at: number,
    reason: NonNullable<SessionRow['end_reason']>,
    by: Principal = 'system',
  ) {
    if (row.state === 'ended') return;
    move(tx, row, { ...NOTHING, state: 'ended', end_reason: reason, ended_at: at });
    const { id: computerSessionId, run_id: runId, kind, host_id: hostId } = row;
    const from = { runId, hostId: hostId ?? '' };
    const news = { computerSessionId, runId, kind, reason };
    deps.publish(tx, from, 'computer.session_ended', by, news);
  }

  function told(tx: WriteTx, from: MirroredRun, news: MirroredNews) {
    if (news.type === 'computer.started') return started(tx, from, news);
    const id = String(news.payload['computerSessionId']);
    const row = rows.get(id);
    // Of a run that began before this desktop had the rows, or of one that is no more.
    if (!row || row.run_id !== from.runId) return;
    const { runId } = from;
    const session = { computerSessionId: id, runId };
    switch (news.type) {
      case 'computer.action':
        rows.counted(tx, id);
        return changed(tx, id);
      case 'computer.takeover_requested': {
        const { reasonKey, url } = COMPUTER_EVENT_PAYLOADS[news.type].parse(news.payload);
        const times = {
          requestedAt: toIso(news.at),
          // The card that follows says when the host ends it.
          expiresAt: toIso(news.at + deps.takeOverMinutes() * 60_000),
        };
        const takeover = JSON.stringify({ reasonKey, ...(url ? { url } : {}), ...times });
        move(tx, row, { ...NOTHING, state: 'taken_over', takeover });
        return deps.publish(tx, from, news.type, news.principal, { ...session, reasonKey });
      }
      case 'computer.takeover_ended':
        move(tx, row, { ...NOTHING, state: 'active' });
        return deps.publish(tx, from, news.type, news.principal, session);
      case 'computer.paused': {
        const { cause } = COMPUTER_EVENT_PAYLOADS[news.type].parse(news.payload);
        return move(tx, row, { ...NOTHING, state: 'paused', pause_cause: cause });
      }
      case 'computer.resumed':
        return move(tx, row, { ...NOTHING, state: 'active' });
      case 'computer.ended': {
        const { reason } = COMPUTER_EVENT_PAYLOADS[news.type].parse(news.payload);
        return over(tx, row, news.at, reason, news.principal);
      }
      default:
        return;
    }
  }

  return {
    told,
    /** The card says what no event does: an open question, and the end of a take-over. */
    shown(tx: WriteTx, from: MirroredRun, card: Card) {
      const row = rows.get(card.computerSessionId);
      if (!row || row.run_id !== from.runId || row.state === 'ended') return;
      const { state, takeover, pausedBy } = card;
      if (state === 'taken_over' && takeover)
        return move(tx, row, { ...NOTHING, state, takeover: JSON.stringify(takeover) });
      if (state === 'paused' && pausedBy)
        return move(tx, row, { ...NOTHING, state, pause_cause: pausedBy });
      if (state === 'active' || state === 'awaiting_approval')
        if (state !== row.state) move(tx, row, { ...NOTHING, state });
    },
    /** The run is over here, and its host will say nothing more about its sessions. */
    finished(tx: WriteTx, runId: string, at: number) {
      for (const row of rows.openThere().filter((one) => one.run_id === runId)) {
        over(tx, row, at, 'run_ended');
        // The log is this Core's again, so the card can change (L24b §4.5).
        const ended = rows.isCut(row.id) ? rows.get(row.id) : undefined;
        if (ended) deps.show(tx, toView(ended));
      }
    },
    /** A session of a host. Undefined for one of this Core. */
    find(id: string): StoredSession | undefined {
      const row = rows.get(id);
      return row && rows.isThere(id) ? row : undefined;
    },
    open: () => rows.openThere(),
    /** The hosts that may still have a picture of a session (L24b §5.16). */
    hostsOf: (blobId: string) => [...new Set(shows.all({ blobId }).map(({ hostId }) => hostId))],
    /** The host has sent it, and it is kept as long as one of this computer (L23 §5.10). */
    arrived(tx: WriteTx, hostId: string, blobId: string) {
      for (const { id, hostId: from } of shows.all({ blobId })) {
        if (from !== hostId) continue;
        deps.blobs.addRef(tx, blobId, { kind: FRAME_OWNER, id });
        countFrames(tx, id, 1);
      }
    },
    views: (): ComputerSessionView[] => rows.openThere().map(toView),
    /** After each change of the row. */
    watch(id: string): Set<() => void> {
      const row = rows.get(id);
      if (!row) throw new KodaError('computer.not_found');
      const known = watchers.get(id) ?? new Set();
      if (row.state !== 'ended') watchers.set(id, known);
      return known;
    },
  };
}
export type MirroredSessions = ReturnType<typeof createMirroredSessions>;
