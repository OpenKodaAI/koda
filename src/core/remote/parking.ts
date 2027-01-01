import { KodaError } from '../kernel';
import type { CallAnswer, CallApprovals, ParkedCall } from './ports';

/**
 * Calls of devices that wait for the person (L24 §3.4). The approval is a row of L09, and the call is
 * here, in memory: a Core that ends takes its calls with it, and what an old card says cannot run
 * anything.
 */

/** A device that asks more has not waited for the first answers. */
export const MAX_WAITING = 8;

interface Waiting {
  readonly deviceId: string;
  readonly digest: string;
  end(answer: CallAnswer): void;
}

export function createParking(approvals: CallApprovals) {
  const waiting = new Map<string, Waiting>();
  let stopped = false;

  /** `settled` runs once, unless the caller lets go first. */
  function follow(deviceId: string, call: ParkedCall, settled: (answer: CallAnswer) => void): void {
    if (stopped || call.signal?.aborted) return settled({ answer: 'gone' });
    const mine = [...waiting.values()].filter((one) => one.deviceId === deviceId);
    if (mine.length >= MAX_WAITING) throw new KodaError('rpc.rate_limited');
    const { approvalId } = approvals.raise({ deviceId, path: call.path, rows: call.rows });
    const left = () => {
      waiting.get(approvalId)?.end({ answer: 'gone' });
      approvals.withdraw(approvalId);
    };
    const end = (answer: CallAnswer) => {
      waiting.delete(approvalId);
      call.signal?.removeEventListener('abort', left);
      settled(answer);
    };
    waiting.set(approvalId, { deviceId, digest: call.digest, end });
    call.signal?.addEventListener('abort', left, { once: true });
  }
  function endWhere(test: (one: Waiting) => boolean): void {
    for (const [approvalId, one] of waiting) {
      if (!test(one)) continue;
      one.end({ answer: 'gone' });
      approvals.withdraw(approvalId);
    }
  }

  return {
    follow,
    /** Comes back after a yes. The caller looks again at everything before it runs the call. */
    wait: (deviceId: string, call: ParkedCall) =>
      new Promise<void>((resolve, reject) => {
        follow(deviceId, call, ({ answer }) => {
          if (answer === 'allow-once') resolve();
          else
            reject(
              new KodaError(answer === 'expired' ? 'remote.call_expired' : 'remote.call_denied'),
            );
        });
      }),
    /** L09 has the last word on the row and says it here. */
    settled: (approvalId: string, answer: CallAnswer): void => waiting.get(approvalId)?.end(answer),
    digestOf: (approvalId: string) => waiting.get(approvalId)?.digest,
    endDevice: (deviceId: string) => endWhere((one) => one.deviceId === deviceId),
    stop(): void {
      stopped = true;
      endWhere(() => true);
    },
  };
}
export type Parking = ReturnType<typeof createParking>;
