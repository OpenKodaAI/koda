import type { Approval } from '@koda/contracts/entities/approval';
import type { TaintState } from '@koda/contracts/entities/guardrails';
import type { Db } from '../../db';
import type { HostRunsDeps } from './ports';

/**
 * `hostlink.sessions.watch` (L24b §5.16). The first answer names every open session, so a desktop
 * that was away finds all it missed. After that come only the sessions that have moved. What
 * happens while a frame is on its way joins the next one.
 */

const PER_ITEM = 1_000;

export interface WatchItem {
  changeSeq: number;
  runsHead: number;
  sessions: { hostSessionId: string; lastSeq: number; taint: TaintState }[];
  usageHead: number;
  automationRunsHead: number;
  approvals: Approval[];
  killSwitch: boolean;
  killSwitchHere?: number;
}
export interface WatchFrame {
  type: 'items';
  items: WatchItem[];
  cursor: number;
}

interface Watcher {
  moved: Set<string>;
  /** Approvals that are new or have another state. */
  asked: Set<string>;
  wake(): void;
}

function openSessions(db: Db, only?: readonly string[]): WatchItem['sessions'] {
  const some = only ? 'and l.session_id in (select value from json_each(?))' : '';
  return db.conn
    .prepare(
      `select l.session_id as hostSessionId, s.last_seq as lastSeq,
         coalesce(t.state, 'clean') as taint
         from link_sessions l join sessions s on s.id = l.session_id
         left join session_taint t on t.session_id = l.session_id
        where l.closed_at is null ${some} order by s.rowid desc`,
    )
    .all(...(only ? [JSON.stringify(only)] : [])) as WatchItem['sessions'];
}

export function createWatch(
  deps: Pick<HostRunsDeps, 'db' | 'changeSeq' | 'usage' | 'killSwitch' | 'killSwitchHere'>,
  heads: {
    runsHead(): number;
    /** The open and the newest settled ones, or those that are named. */
    approvals(changed?: readonly string[]): Approval[];
  },
) {
  const watchers = new Set<Watcher>();
  const endedRuns = deps.db.conn
    .prepare('select coalesce(max(seq), 0) from link_automation_runs')
    .pluck();

  function frameOf(sessions: WatchItem['sessions'], approvals: Approval[]): WatchFrame {
    const changeSeq = deps.changeSeq();
    const here = deps.killSwitchHere();
    const item = (from: number): WatchItem => ({
      ...{ changeSeq, runsHead: heads.runsHead(), usageHead: deps.usage.head() },
      automationRunsHead: endedRuns.get() as number,
      sessions: sessions.slice(from, from + PER_ITEM),
      approvals: from === 0 ? approvals : [],
      killSwitch: deps.killSwitch(),
      ...(here === undefined ? {} : { killSwitchHere: here }),
    });
    const items = [item(0)];
    for (let from = PER_ITEM; from < sessions.length; from += PER_ITEM) items.push(item(from));
    return { type: 'items', items, cursor: changeSeq };
  }

  return {
    /** After a commit. Without a session: something else that the desktop is told about. */
    moved(sessionId?: string): void {
      for (const watcher of watchers) {
        if (sessionId) watcher.moved.add(sessionId);
        watcher.wake();
      }
    },
    asked(approvalId: string): void {
      for (const watcher of watchers) {
        watcher.asked.add(approvalId);
        watcher.wake();
      }
    },
    async *watch(signal: AbortSignal): AsyncGenerator<WatchFrame> {
      let wake = () => undefined as void;
      let again = false;
      const watcher: Watcher = {
        moved: new Set(),
        asked: new Set(),
        wake() {
          again = true;
          wake();
        },
      };
      const stop = () => wake();
      // Listens before it reads, so nothing falls between the two.
      watchers.add(watcher);
      signal.addEventListener('abort', stop);
      try {
        yield frameOf(openSessions(deps.db), heads.approvals());
        while (!signal.aborted) {
          if (!again) await new Promise<void>((resolve) => (wake = resolve));
          if (signal.aborted) return;
          again = false;
          const moved = [...watcher.moved];
          const asked = [...watcher.asked];
          watcher.moved.clear();
          watcher.asked.clear();
          yield frameOf(openSessions(deps.db, moved), heads.approvals(asked));
        }
      } finally {
        watchers.delete(watcher);
        signal.removeEventListener('abort', stop);
      }
    },
  };
}
export type Watch = ReturnType<typeof createWatch>;
