import { createHash } from 'node:crypto';
import type { DeviceChallenge } from '@koda/contracts/entities/remote';
import { toIso, type CancelTimer, type Clock } from '../kernel';

/**
 * The questions that a device signs (L24 §5.9). Each is for one device and one subject, lives for
 * two minutes, and is gone after the first answer, good or bad. All of it is in memory: a Core that
 * starts again has asked nothing.
 */

export const CHALLENGE_MS = 2 * 60_000;
const ID_BYTES = 18;
const SALT_BYTES = 16;

/** An approval, or null for the lock of the device. */
export type Subject = string | null;
interface Live extends DeviceChallenge {
  readonly deviceId: string;
  readonly subject: Subject;
  readonly until: number;
  readonly cancel: CancelTimer;
}

export function createChallenges(deps: {
  clock: Clock;
  random(size: number): Uint8Array;
  /** The device needs another one for this subject. */
  gone(deviceId: string, subject: Subject): void;
}) {
  const live = new Map<string, Live>();
  function drop(one: Live): void {
    one.cancel();
    live.delete(one.challengeId);
  }
  return {
    /** The one that still lives, or a new one. `digest` says what the call was. */
    issue(deviceId: string, subject: Subject, digest: Uint8Array | string): DeviceChallenge {
      const now = deps.clock.now();
      let one = [...live.values()].find(
        (each) => each.deviceId === deviceId && each.subject === subject && each.until > now,
      );
      if (!one) {
        const challengeId = Buffer.from(deps.random(ID_BYTES)).toString('base64url');
        const challenge = createHash('sha256')
          .update(subject ?? deviceId)
          .update(digest)
          .update(deps.random(SALT_BYTES))
          .digest('base64url');
        const until = now + CHALLENGE_MS;
        const cancel = deps.clock.setTimer(CHALLENGE_MS, () => {
          live.delete(challengeId);
          deps.gone(deviceId, subject);
        });
        one = { challengeId, challenge, expiresAt: toIso(until), deviceId, subject, until, cancel };
        live.set(challengeId, one);
      }
      return { challengeId: one.challengeId, challenge: one.challenge, expiresAt: one.expiresAt };
    },
    /** Uses it up. Another device learns nothing and changes nothing. */
    take(deviceId: string, subject: Subject, challengeId: string): string | undefined {
      const one = live.get(challengeId);
      if (one?.deviceId !== deviceId) return undefined;
      drop(one);
      deps.gone(deviceId, one.subject);
      return one.subject === subject && one.until > deps.clock.now() ? one.challenge : undefined;
    },
    forget(deviceId: string): void {
      for (const one of live.values()) if (one.deviceId === deviceId) drop(one);
    },
    clear(): void {
      for (const one of live.values()) drop(one);
    },
  };
}
export type Challenges = ReturnType<typeof createChallenges>;
