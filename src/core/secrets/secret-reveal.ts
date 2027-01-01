import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db } from '../db';
import { KodaError, type Clock } from '../kernel';
import type { Emitter } from './emit';
import type { SecretsHostBridge } from './ports';
import type { SecretCipher } from './secret-cipher';
import { secretPayload, type SecretStoreImpl } from './secret-store';
import type { Vault } from './vault';

/**
 * `secrets.reveal` and `secrets.copy` (L03 §5.3): `local-desktop` only, revealable kinds only, a
 * native confirm main shows (a renderer cannot answer it), 5 per minute across both, an audit
 * event without the value. Copy hands the value to main, which clears the clipboard after 60 s.
 */

export const REVEALS_PER_MINUTE = 5;
const WINDOW_MS = 60_000;
export const CLIPBOARD_CLEAR_MS = 60_000;

export function createSecretReveal(deps: {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  emit: Emitter;
  vault: Vault;
  cipher: SecretCipher;
  store: SecretStoreImpl;
  bridge: SecretsHostBridge;
  confirm(titleKey: string, detailKey: string, params: Record<string, string>): Promise<boolean>;
}) {
  const recent: number[] = [];

  /** One slot of the 5-per-minute budget, or `rpc.rate_limited`. */
  const take = () => {
    const now = deps.clock.now();
    while (recent.length > 0 && (recent[0] ?? 0) <= now - WINDOW_MS) recent.shift();
    if (recent.length >= REVEALS_PER_MINUTE) {
      const retryAfterMs = (recent[0] ?? now) + WINDOW_MS - now;
      throw new KodaError('rpc.rate_limited', { params: { retryAfterMs } });
    }
    recent.push(now);
  };

  async function readConfirmed(id: string, principal: Principal, action: 'reveal' | 'copy') {
    if (principal !== 'local-desktop') {
      throw new KodaError('rpc.forbidden', { params: { reason: 'principal' } });
    }
    const row = deps.store.require(id);
    if (row.revealable !== 1) throw new KodaError('secret.not_revealable');
    deps.vault.requireUnlocked();
    take();
    const confirmed = await deps.confirm(
      `secrets.${action}.confirm_title`,
      `secrets.${action}.confirm_detail`,
      { label: row.label },
    );
    if (!confirmed) throw new KodaError('rpc.cancelled');
    // Read again: the row may have changed while the dialog was open.
    const current = deps.store.require(id);
    return { row: current, value: deps.cipher.read(current) };
  }

  return {
    async reveal(id: string, principal: Principal) {
      const { row, value } = await readConfirmed(id, principal, 'reveal');
      deps.db.write((tx) =>
        deps.emit.emit(tx, 'secret.revealed', principal, secretPayload(row), {
          kind: 'secret',
          id: row.id,
        }),
      );
      return { value: { value }, changeSeq: deps.feed.head() };
    },

    async copy(id: string, principal: Principal) {
      const { row, value } = await readConfirmed(id, principal, 'copy');
      await deps.bridge.call('os.clipboardWriteSecret', {
        value,
        clearAfterMs: CLIPBOARD_CLEAR_MS,
      });
      deps.db.write((tx) =>
        deps.emit.emit(tx, 'secret.copied', principal, secretPayload(row), {
          kind: 'secret',
          id: row.id,
        }),
      );
      return { value: { ok: true as const }, changeSeq: deps.feed.head() };
    },
  };
}

export type SecretReveal = ReturnType<typeof createSecretReveal>;
