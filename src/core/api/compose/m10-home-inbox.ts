import * as z from 'zod';
import { INBOX_DETAIL_MAX } from '@koda/contracts/entities/inbox';
import { createHomeCalls, type HomeCallRow } from '../../hosts';
import type { DeferredWrite, DeferredWriteSource } from '../../inbox';
import type { SecretRedactor } from '../../secrets';
import type { Kernel } from './types';

/** The calls of hosts that a person has to decide about, as the inbox reads them (L25 §2.4). */

const Kept = z.looseObject({
  input: z.unknown(),
  replay: z.looseObject({ recordedAt: z.number() }).nullish(),
});
const Failed = z.looseObject({ code: z.string() });

export function deferredWrites(k: Kernel, redactor: SecretRedactor): DeferredWriteSource {
  const calls = createHomeCalls({ db: k.db, clock: k.clock, publisher: k });
  const run = k.db.conn.prepare<[string], { agentId: string; conversationId: string }>(
    'select agent_id as agentId, conversation_id as conversationId from runs where id = ?',
  );

  function writeOf(row: HomeCallRow): DeferredWrite {
    const caller = run.get(row.runId);
    const kept = Kept.safeParse(row.payload).data;
    const text = kept ? JSON.stringify(kept.input, null, 2) : '';
    return {
      ...{ hostId: row.hostId, callId: row.callId, service: row.tool },
      worker: row.tool === 'delegate' && !Failed.safeParse(row.answer).success,
      runId: caller ? row.runId : null,
      agentId: caller?.agentId ?? null,
      conversationId: caller?.conversationId ?? null,
      // The host says when. It cannot have been after the desktop heard of it.
      recordedAt: Math.min(kept?.replay?.recordedAt ?? row.at, row.at),
      detail: redactor.redact(text).text.slice(0, INBOX_DETAIL_MAX),
    };
  }
  return {
    list: () => calls.open().map(writeOf),
    forCall: (callId) => {
      const found = calls.open().find((row) => row.callId === callId);
      return found && writeOf(found);
    },
  };
}
