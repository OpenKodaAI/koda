import type { WriteTx } from '../../db';
import type { InboxResolver, InboxWriter } from '../ports';
import type { COMPUTER_EVENTS, ConsumedEvent } from './events';

type ComputerEvent = Extract<ConsumedEvent, { name: (typeof COMPUTER_EVENTS)[number] }>;

/** The item of a run whose page waits for the person. A run has one take-over at a time. */
export const takeoverKey = (runId: string): string => `takeover:${runId}`;
/** Both permissions share one item (L25 §5.2). */
export const PERMISSION_KEY = 'computer:permission';

export function applyComputer(
  inbox: InboxWriter & InboxResolver,
  event: ComputerEvent,
  tx: WriteTx,
): void {
  switch (event.name) {
    case 'computer.permission_missing': {
      const { permission, state } = event.payload;
      inbox.add(
        {
          kind: 'failed',
          titleKey: 'inbox.computer_permission',
          titleParams: { permission, state },
          coalesceKey: PERMISSION_KEY,
          href: '/settings/computer',
          eventSeq: event.seq,
          at: event.at,
        },
        tx,
      );
      return;
    }
    case 'computer.takeover_ended':
      inbox.resolve({ coalesceKey: takeoverKey(event.payload.runId) }, 'answered', tx);
      return;
    // A session that ends takes its question with it: a stop, the end of the time or a crash.
    case 'computer.session_ended': {
      const { runId, reason } = event.payload;
      const resolution = reason === 'timeout' ? 'expired' : 'closed';
      inbox.resolve({ coalesceKey: takeoverKey(runId) }, resolution, tx);
    }
  }
}
