import type { Approval } from '@koda/contracts/entities/approval';
import type { ConnectionState } from '../data/connection';
import type { KodaTarget } from '../target';
import type { OwnDevice } from './store';

/**
 * What a card offers here (L24 §5.9, §9). A device may answer what anybody may, with the scope
 * `approve`. What it asked for itself it may confirm with the face or the finger, when the Core sent
 * the question to sign along. The rest is for the computer.
 */
export type AnswerAccess = 'answer' | 'biometric' | 'computer' | 'unreachable';

export function answerAccess(
  approval: Pick<Approval, 'answerableBy' | 'deviceChallenge'> | undefined,
  at: {
    target: KodaTarget;
    own: Pick<OwnDevice, 'canApprove'> | undefined;
    state: ConnectionState;
  },
): AnswerAccess {
  if (at.target !== 'pwa') return 'answer';
  if (at.state !== 'ready' && at.state !== 'locked') return 'unreachable';
  if (approval?.deviceChallenge) return 'biometric';
  return approval?.answerableBy === 'any' && at.own?.canApprove ? 'answer' : 'computer';
}
