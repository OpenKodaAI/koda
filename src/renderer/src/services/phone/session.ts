import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import { KodaError, toKodaError } from '@koda/contracts/errors';
import { lockQuestion } from '../data/commands';
import type { LockQuestion } from '../data/connection';
import type { DataLayer } from '../data/data-layer';
import { runCommand } from '../data/hooks';
import type { Locale } from '@/domain';
import { canConfirm, confirm, register } from './biometric';
import { readOwnDevice } from './own-device';
import { refreshPush } from './push';
import type { PhoneRuntime } from './runtime';

/** The phone's app while it talks to the Core: its own row, the lock and the way out. */
export interface PhoneSession {
  /** Rejects when the person says no or the Core does not take the proof. */
  unlock(): Promise<void>;
  confirmApproval(approval: Approval, answer: ApprovalAnswer): Promise<void>;
  /** The menu of the user. The desktop opened the five minutes for it (L24 §5.9). */
  setUpBiometric(): Promise<void>;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
  keepLocale(locale: Locale): void;
}

const OWN = 'own';
/** How long the last word of the Core can take after the line broke. */
const LAST_WORD_MS = 3_000;

export function startPhoneSession(layer: DataLayer, runtime: PhoneRuntime): PhoneSession {
  const { store, keep, devices } = runtime;
  const client = () => layer.transport.client;
  const ownId = () => layer.connection.current.principal?.slice('device:'.length);

  const sign = async (question: LockQuestion) =>
    confirm(question, (await devices.read())?.credentialId);

  async function refresh(): Promise<void> {
    const id = ownId();
    if (!id) return;
    const own = await readOwnDevice(client(), id);
    store.set({ own });
    await keep.put(OWN, own);
  }
  /**
   * Reads the own row, which is a command: a locked phone gets a new question instead. One counts
   * for two minutes and once (L24 §5.9).
   */
  async function look(): Promise<LockQuestion | undefined> {
    try {
      await refresh();
      // The Core took a command, so it does not ask for the person any more.
      return void layer.connection.unlock();
    } catch (error) {
      const question = lockQuestion(toKodaError(error));
      if (!question) throw error;
      layer.connection.lock(question);
      return question;
    }
  }

  /** One try. A question when the Core wants to see the person first. */
  async function revoke(id: string): Promise<boolean | LockQuestion> {
    try {
      await client().remote.devices.revoke({ id: id as `dev_${string}` });
      return true;
    } catch (error) {
      // The Core closes the line of a device that it forgot, mostly before the answer is out. Its
      // last word there says the same.
      return lockQuestion(toKodaError(error)) ?? layer.connection.waitFor('unpaired', LAST_WORD_MS);
    }
  }
  /** Whether the computer forgot this phone. The person can say no to the question. */
  async function leave(): Promise<boolean> {
    const id = ownId();
    const { state } = layer.connection.current;
    if (!id || (state !== 'ready' && state !== 'locked')) return false;
    const answer = await revoke(id);
    if (typeof answer === 'boolean') return answer;
    try {
      await client().remote.verify(await sign(answer));
    } catch {
      return false;
    }
    return (await revoke(id)) === true;
  }

  let seen = layer.connection.current.state;
  layer.connection.onChange(({ state }) => {
    if (state === seen) return;
    seen = state;
    if (state === 'unpaired') return layer.forget();
    if (state !== 'ready') return;
    // Neither is worth a message: the row comes with the next connection, the address too.
    look().catch(() => undefined);
    refreshPush(client()).catch(() => undefined);
  });

  return {
    refresh,
    async unlock() {
      const question = await look();
      if (!question) return;
      await client().remote.verify(await sign(question));
      layer.connection.unlock();
    },
    async confirmApproval({ id, deviceChallenge }, answer) {
      if (!deviceChallenge) return;
      const userVerification = await sign(deviceChallenge);
      await runCommand('approvals.answer', { approvalId: id, answer, userVerification });
    },
    async setUpBiometric() {
      const hash = runtime.handshakeHash();
      if (!hash || !(await canConfirm())) throw new KodaError('remote.webauthn_not_allowed');
      const credential = await register(hash, store.get().own?.name ?? 'Koda');
      await client().remote.devices.registerWebauthn(credential);
      const device = await devices.read();
      if (device) await devices.write({ ...device, credentialId: credential.credentialId });
      await refresh();
    },
    /**
     * The device leaves first. In every case the phone forgets its key and everything it has, and
     * it says so when the computer did not hear of it (R5427).
     */
    async signOut() {
      await runtime.forget((await leave()) ? undefined : 'listed');
      // What the screens hold in memory goes with the page.
      location.reload();
    },
    keepLocale: (locale) => void keep.put('locale', locale).catch(() => undefined),
  };
}
