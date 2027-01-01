import type { MirroredEvent } from '@koda/contracts/link/hostlink-runs';
import { LINK_LIMITS, type LinkArtifact, type LinkFile } from '@koda/contracts/link/shared';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import { toEventItem, type EngineLog } from '../log/log';
import { cardsOf } from '../mirror/cards';

/** What of a frame the events may take. The rest is for the numbers and the envelope. */
const PAGE_BYTES = LINK_LIMITS.messageBytes / 2;

export interface LogPage {
  events: MirroredEvent[];
  /** Numbers whose event is not there any more: a snapshot of a message that has ended (R4880). */
  skipped: [number, number][];
  lastSeq: number;
  more: boolean;
}

/** What the log does not hold of a file: it travels beside the event that names it. */
export interface PageFiles {
  files(messageId: string): readonly LinkFile[];
  artifacts(ids: readonly string[]): readonly LinkArtifact[];
}

/** The events of a session behind `after`, in the form that a mirror of it takes (L24b §5.16). */
export function pageOfLog(
  log: Pick<EngineLog, 'readAll' | 'lastSeq'>,
  sessionId: string,
  { after, limit }: { after: number; limit: number },
  of: PageFiles,
): LogPage {
  const lastSeq = log.lastSeq(sessionId);
  const events: MirroredEvent[] = [];
  const skipped: [number, number][] = [];
  let at = after;
  let bytes = 0;
  let full = false;
  for (const stored of log.readAll(sessionId, after, limit)) {
    const files =
      stored.type === 'message.created' && !stored.tombstone && stored.messageId !== null
        ? of.files(stored.messageId)
        : [];
    const cards = stored.tombstone ? [] : cardsOf(stored.payload).map((card) => card.artifactId);
    const artifacts = cards.length ? of.artifacts(cards) : [];
    const event: MirroredEvent = {
      ...toEventItem(stored),
      principal: PrincipalSchema.parse(stored.principal),
      ...(files.length ? { files: [...files] } : {}),
      ...(artifacts.length ? { artifacts: [...artifacts] } : {}),
    };
    bytes += Buffer.byteLength(JSON.stringify(event));
    full = events.length > 0 && bytes > PAGE_BYTES;
    if (full) break;
    if (stored.seq > at + 1) skipped.push([at + 1, stored.seq - 1]);
    events.push(event);
    at = stored.seq;
  }
  // Behind the last event that is still there, nothing but removed ones can follow.
  if (!full && events.length < limit && at < lastSeq) {
    skipped.push([at + 1, lastSeq]);
    at = lastSeq;
  }
  return { events, skipped, lastSeq, more: at < lastSeq };
}
