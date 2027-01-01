import type { ComputerPause } from '@koda/contracts/views/computer';
import type { WriteTx } from '../../db';
import type { LiveSession } from './live-session';
import type { SessionRecords } from './ports';

/** What a pause of a session writes (L23 §4.1). */
export function pauseOf(records: SessionRecords, { id, actor }: LiveSession, cause: ComputerPause) {
  return {
    pause_cause: cause,
    write(tx: WriteTx): void {
      records.log(tx, actor, 'computer.paused', 'system', { computerSessionId: id, cause });
      if (cause === 'user_input')
        records.publish(
          tx,
          'computer.user_input_detected',
          'system',
          { computerSessionId: id, runId: actor.runId },
          actor.runId,
        );
    },
  };
}
