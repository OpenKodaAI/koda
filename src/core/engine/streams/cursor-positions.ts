import { SessionCursorSchema, type SessionCursor } from '@koda/contracts/entities/message';

/**
 * `streams.ack` for `sessions.events` (L01 §5.7 credit, L06 §5.2). The client acknowledges the
 * last `{ sessionId, seq }` it applied; the credit window counts in stream positions, which grow
 * with every item sent (a session's `seq` restarts at a clear or a rewind, so it cannot be the
 * position itself). This map remembers, in send order, at which position the stream's cursor
 * became each `{ sessionId, seq }`, and answers an acknowledged cursor with the position of the
 * last item that carried that session up to that seq. Deltas move no cursor, so they are counted
 * as acknowledged only when a later cursor is: the credit is never over-counted. Positions start
 * at 1.
 */

interface Mark {
  sessionId: string;
  seq: number;
  position: number;
}

/** At most this many marks are kept unacknowledged (bounded by the stream's own credit). */
const MAX_MARKS = 4_096;

export interface CursorPositions {
  /** The stream's cursor is `cursor` once the item at `position` is sent. */
  note(cursor: SessionCursor, position: number): void;
  /**
   * The position an acknowledged cursor stands for: 0 (nothing acknowledged) for a well-formed
   * cursor this stream never reached or already passed, `undefined` for one that is not a
   * `{ sessionId, seq }` (the registry answers `rpc.invalid_input`).
   */
  positionOf(cursor: unknown): number | undefined;
}

export function createCursorPositions(): CursorPositions {
  let marks: Mark[] = [];
  return {
    note(cursor, position) {
      const last = marks.at(-1);
      if (last && last.sessionId === cursor.sessionId && last.seq === cursor.seq) return;
      marks.push({ sessionId: cursor.sessionId, seq: cursor.seq, position });
      if (marks.length > MAX_MARKS) marks = marks.slice(marks.length - MAX_MARKS);
    },
    positionOf(cursor) {
      const parsed = SessionCursorSchema.safeParse(cursor);
      if (!parsed.success) return undefined;
      const { sessionId, seq } = parsed.data;
      for (let i = marks.length - 1; i >= 0; i -= 1) {
        const mark = marks[i];
        if (!mark || mark.sessionId !== sessionId || mark.seq > seq) continue;
        // Marks before the acknowledged one can never be acknowledged again usefully.
        if (i > 0) marks = marks.slice(i);
        return mark.position;
      }
      return 0;
    },
  };
}
