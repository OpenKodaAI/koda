import type { SecretRef } from '@koda/contracts/entities/vault';
import { KodaError, type CancelTimer, type Clock } from '../kernel';
import type { HeldSecrets, SecretInfo, SecretRedactor, SecretStore } from './ports';

/** A run that ended may still have a call that is being put away (L24b §5.10). */
export const KEPT_AFTER_MS = 10 * 60_000;

interface Lent {
  bytes: Buffer;
  expiresAt: number | undefined;
}
interface Share {
  values: Map<string, Lent>;
  wipe?: CancelTimer;
}

/**
 * The credentials that a desktop lent to the runs of a host Core (L24b §5.10). They are in the
 * memory of this process and nowhere else, one share for each run, so the end of one run takes
 * nothing from another. A host has no secrets of its own: every read goes to a share. A value whose
 * time is over is one that the host does not have.
 */
export function createHeldSecrets(
  redactor: SecretRedactor,
  clock: Clock,
): HeldSecrets & {
  store: Pick<SecretStore, 'resolve' | 'resolveForSpawn'>;
  info: SecretInfo;
} {
  const runs = new Map<string, Share>();
  const listeners = new Set<(runId: string) => void>();
  const scope = (runId: string) => `run:${runId}`;
  const works = (lent: Lent | undefined): lent is Lent =>
    lent !== undefined && (lent.expiresAt === undefined || lent.expiresAt > clock.now());

  const read = (ref: string) => {
    // The newest share of a reference is the one that was refreshed last.
    for (const { values } of [...runs.values()].reverse()) {
      const lent = values.get(ref);
      if (works(lent)) return lent.bytes.toString('utf8');
    }
    return undefined;
  };
  const resolve = (ref: SecretRef) => {
    const value = read(ref);
    if (value === undefined) throw new KodaError('host.credential_expired');
    return value;
  };
  function wipe(runId: string): void {
    const share = runs.get(runId);
    if (!share) return;
    share.wipe?.();
    for (const { bytes } of share.values.values()) bytes.fill(0);
    runs.delete(runId);
    redactor.release(scope(runId));
  }

  return {
    lend(runId, sent) {
      const share: Share = { values: runs.get(runId)?.values ?? new Map() };
      runs.get(runId)?.wipe?.();
      for (const { ref, value, expiresAt } of sent) {
        share.values.get(ref)?.bytes.fill(0);
        share.values.set(ref, { bytes: Buffer.from(value, 'utf8'), expiresAt });
      }
      runs.delete(runId);
      runs.set(runId, share);
      const texts = [...share.values.values()].map(({ bytes }) => bytes.toString('utf8'));
      redactor.prime(scope(runId), texts, 'credential');
      for (const listener of listeners) listener(runId);
    },
    has: (runId, ref) => works(runs.get(runId)?.values.get(ref)),
    drop(runId) {
      const share = runs.get(runId);
      if (share && !share.wipe) share.wipe = clock.setTimer(KEPT_AFTER_MS, () => wipe(runId));
    },
    close() {
      for (const runId of [...runs.keys()]) wipe(runId);
    },
    onLent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    store: {
      resolve,
      resolveForSpawn(refs, { childId }) {
        const env = Object.fromEntries(
          Object.entries(refs).map(([name, ref]) => [name, resolve(ref)]),
        );
        redactor.prime(`child:${childId}`, Object.values(env));
        return env;
      },
    },
    info: {
      hint: () => null,
      health: (secretId) => (read(`secret://${secretId}`) === undefined ? 'locked' : 'ok'),
      onUnlocked: (fn) => {
        const listener = () => fn();
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}
