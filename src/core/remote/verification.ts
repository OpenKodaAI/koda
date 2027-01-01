import type { DeviceChallenge, UserVerification } from '@koda/contracts/entities/remote';
import type { Db } from '../db';
import { KodaError, isKodaError, toIso, type Clock } from '../kernel';
import { createChallenges } from './challenges';
import type { Credentials } from './credentials';
import type { DeviceRecord, RemoteVerify } from './ports';
import { checkAssertion } from './webauthn';

/**
 * The check on the device (L24 §5.9): whether an assertion proves the person, and until when a
 * device that asks for it stays open. What is open is known in memory only, per device and not per
 * connection.
 */

export const OPEN_MS = 15 * 60_000;

export function createVerification(deps: {
  db: Db;
  clock: Clock;
  random(size: number): Uint8Array;
  devices: { get(id: string): DeviceRecord | undefined };
  credentials: Pick<Credentials, 'get' | 'counted'>;
  /** The view of this approval shows a challenge that no longer counts. */
  refresh(approvalId: string): void;
}) {
  const { clock, credentials } = deps;
  const openUntil = new Map<string, number>();
  const challenges = createChallenges({
    ...deps,
    gone: (_deviceId, subject) => {
      if (subject !== null) deps.refresh(subject);
    },
  });
  const confirms = (id: string) => {
    const device = deps.devices.get(id);
    return device?.state === 'active' && device.confirmOnDevice ? device : undefined;
  };

  function proves(deviceId: string, subject: string | null, proof: UserVerification): boolean {
    const challenge = challenges.take(deviceId, subject, proof.challengeId);
    const device = confirms(deviceId);
    const credential = device && credentials.get(deviceId);
    if (challenge === undefined || !device || !credential) return false;
    try {
      const expected = { origin: device.origin, challenge };
      const signCount = checkAssertion(proof.assertion, credential, expected);
      deps.db.write((tx) => credentials.counted(tx, deviceId, signCount));
    } catch (error) {
      if (isKodaError(error) && error.code === 'remote.webauthn_invalid') return false;
      throw error;
    }
    openUntil.set(deviceId, clock.now() + OPEN_MS);
    return true;
  }
  const port: RemoteVerify = {
    check: (deviceId, approvalId, proof) => proves(deviceId, approvalId, proof),
  };

  return {
    ...port,
    confirms: (deviceId: string) => {
      const device = confirms(deviceId);
      return device !== undefined && credentials.get(deviceId) !== undefined;
    },
    /** `remote.verify`. */
    unlock(deviceId: string, proof: UserVerification): { ok: true; verifiedUntil: string } {
      if (!proves(deviceId, null, proof)) throw new KodaError('remote.verification_failed');
      return { ok: true, verifiedUntil: toIso(clock.now() + OPEN_MS) };
    },
    /** For the view of the device that made the call. Undefined when it cannot confirm. */
    challengeFor: (deviceId: string, approvalId: string, digest: string) =>
      confirms(deviceId) && challenges.issue(deviceId, approvalId, digest),
    /** Refuses a command of a device that waited too long. */
    checkOpen(deviceId: string): void {
      if (!confirms(deviceId) || (openUntil.get(deviceId) ?? 0) > clock.now()) return;
      const { challengeId, challenge }: DeviceChallenge = challenges.issue(deviceId, null, 'open');
      throw new KodaError('remote.verification_required', { params: { challengeId, challenge } });
    },
    /** A command of the device was accepted. */
    accepted(deviceId: string): void {
      if (!confirms(deviceId)) openUntil.delete(deviceId);
      else if ((openUntil.get(deviceId) ?? 0) > clock.now())
        openUntil.set(deviceId, clock.now() + OPEN_MS);
    },
    ended(deviceId: string): void {
      openUntil.delete(deviceId);
      challenges.forget(deviceId);
    },
    stop: challenges.clear,
  };
}
export type Verification = ReturnType<typeof createVerification>;
