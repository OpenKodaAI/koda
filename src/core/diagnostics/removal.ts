import type { RemovalResult } from '@koda/contracts/entities/release';
import type { WipeStepResult } from '@koda/contracts/entities/storage';
import type { BridgeParams, BridgeResult } from '@koda/contracts/host-bridge';
import type { RemovalStep } from '@koda/contracts/views/release';
import { asKodaError, KodaError, type Clock, type Logger } from '../kernel';

/** The uninstaller waits 60 s for all of it, and 5 s of them are for the Core to stop (L01 §3.6). */
const STEP_MS = { 'wake-timers': 10_000, 'login-item': 10_000, hosts: 15_000, secrets: 15_000 };

type Outcome = readonly WipeStepResult[];
type Bridge = 'os.confirm' | 'loginItem.remove' | 'power.cancelAllWakes';

export interface RemovalDeps {
  clock: Clock;
  logger: Logger;
  bridge: { call<M extends Bridge>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>> };
  /** Runs that work now. */
  activeRuns(): number;
  /** L24b §5.23: one row for each host. Absent: this Core cannot reach one, and the step fails. */
  forgetHosts?: (() => Promise<Outcome>) | undefined;
  /** What is owed outside of this computer or of the data: hooks, grants, paired devices. */
  revokeAll(): Promise<Outcome>;
  /** The wipe of L02 §5.11 after `done`. It asks nobody: the question was here. */
  wipe(done: Outcome): Promise<Outcome>;
}

export interface RemovalInput {
  wipeData: boolean;
  forgetHosts: boolean;
}

/** A grant that only the person can end at the vendor is a note to them and no failure. */
const failed = (rows: Outcome) =>
  rows.filter(({ ok, errorKey }) => !ok && errorKey !== 'integrations.revoke_manually');

/** What the wipe tells again: it has a step of its own here, and the data can be gone without it. */
const TOLD_BEFORE: ReadonlySet<string> = new Set([
  ...['revoke', 'integrations', 'devices', 'hosts'],
  ...['loginItem.remove', 'power.cancelAllWakes'],
]);
/**
 * Files that Chromium opens in main at each start, so that Windows does not delete them while Koda
 * runs. They hold nothing of a person, and the uninstaller takes them with the folder. What a
 * window writes is not among them.
 */
const HELD =
  /^(?:lockfile|Singleton\w+|Local State|Preferences|Network|Cache|(?:Code|GPU|Dawn\w*|\w*Shader) ?Cache|Shared Dictionary|DIPS.*)$/;
const kept = (rows: Outcome) =>
  rows.filter(
    ({ ok, step, target }) =>
      !ok &&
      !TOLD_BEFORE.has(step) &&
      !TOLD_BEFORE.has(target) &&
      !(step === 'delete' && HELD.test(target)),
  );

/** `app.prepareRemoval` (L29 §5.11). */
export function createRemoval(deps: RemovalDeps) {
  const { clock, logger, bridge } = deps;
  /** The clients of `--prepare-removal`. The uninstaller has asked the person already. */
  const windowless = new Set<string>();

  async function within<T>(ms: number, work: Promise<T>): Promise<T> {
    let cancel: () => void = () => undefined;
    const late = new Promise<never>((_, reject) => {
      cancel = clock.setTimer(ms, () => reject(new KodaError('rpc.timeout')));
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      cancel();
    }
  }

  async function ask({ wipeData }: RemovalInput): Promise<void> {
    const runs = deps.activeRuns();
    if (runs > 0) throw new KodaError('app.runs_active', { params: { count: runs } });
    const { confirmed } = await bridge.call('os.confirm', {
      titleKey: 'privacy.remove_title',
      detailKey: wipeData ? 'privacy.remove_and_wipe' : 'privacy.remove_keep_data',
    });
    if (!confirmed) throw new KodaError('rpc.cancelled', { detail: 'removal' });
  }

  return {
    /** Main says that a client has no window (L01 §3.6). */
    noWindow: (clientId: string) => void windowless.add(clientId),

    async prepare(input: RemovalInput, clientId: string): Promise<RemovalResult> {
      if (!windowless.has(clientId)) await ask(input);
      const steps: RemovalResult['steps'] = [];
      const done: WipeStepResult[] = [];
      /** A step that fails is told, and the next one still runs. */
      const step = async (key: RemovalStep, work: () => Promise<boolean>): Promise<boolean> => {
        const ok = await work().catch((error: unknown) => {
          logger.warn('removal.step_failed', { step: key, code: asKodaError(error).code });
          return false;
        });
        steps.push({ key, ok });
        return ok;
      };
      const rows = (key: 'hosts' | 'secrets', work: () => Promise<Outcome>) =>
        step(key, async () => {
          const outcome = await within(STEP_MS[key], work());
          done.push(...outcome);
          // The target can be the name of a host or a vendor, so the log gets a number.
          const count = failed(outcome).length;
          if (count > 0) logger.warn('removal.step_failed', { step: key, count });
          return count === 0;
        });

      await step('wake-timers', async () => {
        const work = bridge.call('power.cancelAllWakes', {});
        return (await within(STEP_MS['wake-timers'], work)).ok;
      });
      await step('login-item', async () => {
        return (await within(STEP_MS['login-item'], bridge.call('loginItem.remove', {}))).ok;
      });
      if (input.forgetHosts)
        await rows('hosts', async () => {
          if (!deps.forgetHosts) throw new KodaError('host.unreachable');
          return deps.forgetHosts();
        });
      if (!input.wipeData) return { steps };
      const revoked = await rows('secrets', () => deps.revokeAll());
      // The data holds what a second try needs to take back the rest. "Delete all data" goes on in
      // any case, for a person who wants it gone first (L02 §5.11).
      await step('data', async () => revoked && kept(await deps.wipe(done)).length === 0);
      return { steps };
    },
  };
}
export type Removal = ReturnType<typeof createRemoval>;
