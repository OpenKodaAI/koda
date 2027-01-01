import type { SessionCursor } from '@koda/contracts/entities/message';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import { fail } from '../kernel';

type Mark = { cursor: SessionCursor | undefined; bytes: number };

function position(item: SessionStreamItem): SessionCursor | undefined {
  switch (item.kind) {
    case 'event':
      return { sessionId: item.sessionId, seq: item.seq };
    case 'live.snapshot':
      return item.asOf;
    case 'session.switched':
      return { sessionId: item.toSessionId, seq: 0 };
    default:
      return undefined;
  }
}

function valid(cursor: unknown): cursor is SessionCursor {
  return (
    !!cursor &&
    typeof cursor === 'object' &&
    'sessionId' in cursor &&
    typeof cursor.sessionId === 'string' &&
    /^ses_[0-9A-HJKMNP-TV-Z]{26}$/.test(cursor.sessionId) &&
    'seq' in cursor &&
    typeof cursor.seq === 'number' &&
    Number.isSafeInteger(cursor.seq) &&
    cursor.seq >= 0
  );
}

/** L06 §5.2. Acknowledgements cross rewinds in stream order. Deltas consume credit without moving the cursor. */
export class SessionCredit {
  private readonly sent: Mark[] = [];
  private bytes = 0;
  private last: SessionCursor | undefined;

  constructor(private readonly limits: { bufferItems: number; bufferBytes: number }) {}

  record(item: SessionStreamItem): SessionCursor | undefined {
    if (item.kind === 'heartbeat' || item.kind === 'resync') return undefined;
    if (this.sent.length >= this.limits.bufferItems || this.bytes >= this.limits.bufferBytes)
      return this.last;
    const at = position(item);
    const cursor =
      at && (at.sessionId !== this.last?.sessionId || at.seq !== this.last.seq) ? at : undefined;
    if (cursor) this.last = cursor;
    const bytes = JSON.stringify(item).length;
    this.sent.push({ cursor, bytes });
    this.bytes += bytes;
    return undefined;
  }

  ack(cursor: unknown) {
    if (!valid(cursor)) fail('rpc.invalid_input', 'cursor');
    const end = this.sent.findLastIndex(
      (mark) => mark.cursor?.sessionId === cursor.sessionId && mark.cursor.seq <= cursor.seq,
    );
    for (const mark of this.sent.splice(0, end + 1)) this.bytes -= mark.bytes;
  }
}
