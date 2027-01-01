import type { TaintState } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult, WriteTx } from '../../db';
import type { Taint } from '../ports';
import type { SecretRedactor } from '../../secrets';
import { createRunUrls } from './run-urls';
import { emit, guardrailsChange, type StoreContext } from '../store/context';

/**
 * Session taint (L09 §4.3, §5.15): `clean` < `exposed` < `tainted`. The process keeps a monotone
 * in-memory copy: a row deleted or lowered by a foreign connection never lowers a session's state
 * for this process (AC 70); only `clear` (`/clear`, "Clear conversation") lowers it. File marks,
 * `run_urls` and their URL normalisation live here too.
 */

export const MAX_TAINTED_FILES = 10_000;
const MAX_SOURCES = 50;
const RANK: Record<TaintState, number> = { clean: 0, exposed: 1, tainted: 2 };
const max = (a: TaintState, b: TaintState): TaintState => (RANK[a] >= RANK[b] ? a : b);

interface FileMark {
  path: string;
  sha256: string;
  sessionId: string;
  runId: string;
}

interface FileChanges {
  hostId: string | null;
  sessionId: string;
  runId: string;
  files: readonly { path: string; sha256: string; from?: string }[];
}

export interface TaintStore extends Taint {
  /** Raises a session to `level` (never lowers it) and records the source. */
  raise(sessionId: string, level: 'exposed' | 'tainted', source: string, tx: WriteTx): void;
  /**
   * The last sources of the session, oldest first. A source is listed once: a page that is read
   * again and again must not push another source out (L23 §5.5).
   */
  sources(sessionId: string): readonly string[];
  /** `/clear`: the session's context is new; file marks stay (§4.3). */
  clear(sessionId: string, tx: WriteTx): void;
  /** Whether reading `path` with this content taints the reader (a matching mark). */
  fileMarked(path: string, hostId: string | null, sha: string): boolean;
  /** Whether `path` has a mark at all, for a person who looks for what to clear. */
  hasFileMark(path: string, hostId: string | null): boolean;
  /** An untainted write or an outside change drops the mark. */
  dropFileMark(path: string, hostId: string | null, tx: WriteTx): void;
  /**
   * A native file tool wrote `path` (§5.15 effect 5; adv-m3 guardrails #13): a tainted
   * session's write records the mark, any other write drops it.
   */
  fileWritten(
    input: {
      path: string;
      hostId: string | null;
      sha256: string;
      sessionId: string;
      runId: string;
    },
    tx: WriteTx,
  ): void;
  /** A tainted run or a possible copy of an existing mark needs verified file digests. */
  needsFingerprints(sessionId: string, hostId: string | null): boolean;
  filesChanged(input: FileChanges, tx: WriteTx): void;
  clearFileTaint(path: string, hostId: string | null, by: Principal): CommandResult<{ ok: true }>;
  recordUrl(rootRunId: string, url: string, source: 'search' | 'user', tx: WriteTx): void;
  urlFree(rootRunId: string, url: string): boolean;
}

export function createTaintStore(ctx: StoreContext & { redactor: SecretRedactor }): TaintStore {
  const urls = createRunUrls(ctx);
  const { db, clock } = ctx;
  const seen = new Map<string, TaintState>();

  const stored = (sessionId: string): TaintState => {
    const row = db.conn
      .prepare('SELECT state FROM session_taint WHERE session_id = ?')
      .get(sessionId) as { state: TaintState } | undefined;
    return row?.state ?? 'clean';
  };

  function state(sessionId: string): TaintState {
    const next = max(seen.get(sessionId) ?? 'clean', stored(sessionId));
    if (next !== 'clean') seen.set(sessionId, next);
    return next;
  }

  function write(tx: WriteTx, sessionId: string, level: TaintState, sources: readonly string[]) {
    if (level === 'clean') {
      tx.conn.prepare('DELETE FROM session_taint WHERE session_id = ?').run(sessionId);
      return;
    }
    const now = clock.now();
    tx.conn
      .prepare(
        `INSERT INTO session_taint (session_id, state, exposed_at, tainted_at, sources)
         VALUES (@id, @state, @now, @tainted, @sources)
         ON CONFLICT (session_id) DO UPDATE SET state = @state, sources = @sources,
           tainted_at = COALESCE(session_taint.tainted_at, @tainted)`,
      )
      .run({
        id: sessionId,
        state: level,
        now,
        tainted: level === 'tainted' ? now : null,
        sources: JSON.stringify(sources.slice(-MAX_SOURCES)),
      });
  }

  function sourcesOf(sessionId: string): string[] {
    const row = db.conn
      .prepare('SELECT sources FROM session_taint WHERE session_id = ?')
      .get(sessionId) as { sources: string } | undefined;
    return row ? (JSON.parse(row.sources) as string[]) : [];
  }

  const saveMark = db.conn.prepare(
    `INSERT INTO tainted_files (path, host_id, sha256, session_id, run_id, at)
     VALUES (@path, @hostId, @sha256, @sessionId, @runId, @at)
     ON CONFLICT (IFNULL(host_id, ''), path) DO UPDATE SET sha256 = @sha256,
       session_id = @sessionId, run_id = @runId, at = @at`,
  );
  function putMark(mark: FileMark, hostId: string | null) {
    saveMark.run({ ...mark, hostId, at: clock.now() });
  }

  function existingMarks(hostId: string | null, files: FileChanges['files'], tx: WriteTx) {
    const rows = tx.conn
      .prepare(
        `SELECT path, sha256, session_id AS sessionId, run_id AS runId FROM tainted_files
         WHERE IFNULL(host_id, '') = ? AND sha256 IN (SELECT value FROM json_each(?))
         ORDER BY at, rowid`,
      )
      .all(hostId ?? '', JSON.stringify(files.map((file) => file.sha256))) as FileMark[];
    return {
      byPath: new Map(rows.map((row) => [row.path, row])),
      byHash: new Map(rows.map((row) => [row.sha256, row])),
    };
  }

  function trimMarks(tx: WriteTx) {
    const { n } = tx.conn.prepare('SELECT count(*) AS n FROM tainted_files').get() as { n: number };
    if (n <= MAX_TAINTED_FILES) return;
    tx.conn
      .prepare(
        'DELETE FROM tainted_files WHERE rowid IN (SELECT rowid FROM tainted_files ORDER BY at, rowid LIMIT ?)',
      )
      .run(n - MAX_TAINTED_FILES);
    emit(
      ctx,
      tx,
      'limit.reached',
      'system',
      { limit: 'tainted_files' },
      { kind: 'guardrails', id: 'tainted_files' },
    );
  }

  return {
    state,
    sources: sourcesOf,

    raise(sessionId, level, source, tx) {
      const before = state(sessionId);
      const next = max(before, level);
      const known = sourcesOf(sessionId);
      write(tx, sessionId, next, known.includes(source) ? known : [...known, source]);
      tx.afterCommit(() => seen.set(sessionId, max(seen.get(sessionId) ?? 'clean', next)));
      if (next !== before) {
        emit(
          ctx,
          tx,
          'session.tainted',
          'system',
          { sessionId, state: next, source: source.slice(0, 64) },
          {
            kind: 'session',
            id: sessionId,
          },
        );
        ctx.feed.append(tx, [guardrailsChange(sessionId)]);
      }
    },

    clear(sessionId, tx) {
      write(tx, sessionId, 'clean', []);
      tx.afterCommit(() => seen.delete(sessionId));
      ctx.feed.append(tx, [guardrailsChange(sessionId)]);
    },

    seed(fromSessionId, toSessionId, tx) {
      const from = state(fromSessionId);
      if (from === 'clean') return;
      const next = max(state(toSessionId), from);
      write(tx, toSessionId, next, [...sourcesOf(toSessionId), `seed:${fromSessionId}`]);
      tx.afterCommit(() => seen.set(toSessionId, next));
    },

    markFile(input, tx) {
      if (state(input.sessionId) !== 'tainted') return;
      putMark(input, input.hostId);
      trimMarks(tx);
    },

    fileMarked(path, hostId, sha) {
      const row = db.conn
        .prepare("SELECT sha256 FROM tainted_files WHERE IFNULL(host_id, '') = ? AND path = ?")
        .get(hostId ?? '', path) as { sha256: string } | undefined;
      return row?.sha256 === sha;
    },

    hasFileMark: (path, hostId) =>
      db.conn
        .prepare("SELECT 1 FROM tainted_files WHERE IFNULL(host_id, '') = ? AND path = ?")
        .get(hostId ?? '', path) !== undefined,

    dropFileMark(path, hostId, tx) {
      tx.conn
        .prepare("DELETE FROM tainted_files WHERE IFNULL(host_id, '') = ? AND path = ?")
        .run(hostId ?? '', path);
    },

    fileWritten(input, tx) {
      if (state(input.sessionId) === 'tainted') this.markFile(input, tx);
      else this.dropFileMark(input.path, input.hostId, tx);
    },

    needsFingerprints(sessionId, hostId) {
      if (state(sessionId) === 'tainted') return true;
      return (
        db.conn
          .prepare("SELECT 1 FROM tainted_files WHERE IFNULL(host_id, '') = ? LIMIT 1")
          .get(hostId ?? '') !== undefined
      );
    },

    filesChanged({ sessionId, runId, hostId, files }, tx) {
      // Snapshot prior marks before dropping old names. A copy in the same batch may still
      // refer to content at a path that the command has already replaced.
      const tainted = state(sessionId) === 'tainted';
      const known = tainted ? undefined : existingMarks(hostId, files, tx);
      for (const { path, sha256, from } of files) {
        const prior = from === undefined ? known?.byHash.get(sha256) : known?.byPath.get(from);
        if (from !== undefined && from !== path) this.dropFileMark(from, hostId, tx);
        if (tainted) putMark({ path, sha256, sessionId, runId }, hostId);
        else if (prior?.sha256 === sha256) putMark({ ...prior, path }, hostId);
        else this.dropFileMark(path, hostId, tx);
      }
      trimMarks(tx);
    },

    clearFileTaint(path, hostId) {
      return db.write((tx) => {
        this.dropFileMark(path, hostId, tx);
        return {
          value: { ok: true as const },
          changeSeq: ctx.feed.append(tx, [guardrailsChange(null)]),
        };
      });
    },

    recordUrl(rootRunId, url, source, tx) {
      urls.record(tx, rootRunId, [url], source);
    },

    urlFree: urls.has,
  };
}
