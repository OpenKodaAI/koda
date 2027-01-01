import { KodaError } from '@koda/contracts/errors';
import { fail, result, str } from '../kernel';
import type { MockVaultStart } from '../params';
import type { MockState } from '../state';
import { secretRows } from './secrets-reveal';
import type { MockContext, MockHandlers } from './types';

const PASSPHRASE_MIN = 12;
/** What opens the vault of `?vault=locked`. */
export const MOCK_PASSPHRASE = 'correct horse battery';
/** The recovery passphrase of `?vault=locked` and `?vault=unreadable`. */
export const MOCK_RECOVERY = 'paper in the drawer';
const FREE_ATTEMPTS = 5;

// An in-memory verifier only. A browser without SubtleCrypto can show onboarding, but cannot
// verify a re-key. The mock never retains a passphrase or generates encryption keys.
function verifier(value: string): Promise<ArrayBuffer> {
  const normalized = value.normalize('NFC');
  if ([...normalized].length < PASSPHRASE_MIN) fail('vault.weak_passphrase');
  return digest(normalized);
}

function digest(value: string): Promise<ArrayBuffer> {
  const bytes = new TextEncoder().encode(value);
  const check = globalThis.crypto?.subtle?.digest('SHA-256', bytes);
  bytes.fill(0);
  return check ?? Promise.resolve(new ArrayBuffer(0));
}

async function verify(check: Promise<ArrayBuffer> | null, value: unknown) {
  if (!check || typeof value !== 'string') fail('rpc.invalid_input');
  const expected = new Uint8Array(await check);
  if (!expected.length) fail('vault.unavailable');
  const actual = new Uint8Array(await digest(value.normalize('NFC')));
  if (expected.some((byte, i) => byte !== actual[i])) fail('vault.wrong_passphrase');
}

/** `?vault=`: how the vault is found when the mock Core starts (L03 §4.1). */
export function startVault(state: MockState, start: MockVaultStart): void {
  const closed = start === 'locked' || start === 'unreadable';
  const method = start === 'locked' ? 'passphrase' : start === 'unreadable' ? 'safe-storage' : null;
  state.vault = { state: start, method };
  if (start === 'locked') state.passphraseCheck = verifier(MOCK_PASSPHRASE);
  if (!closed) return;
  state.recoveryCheck = verifier(MOCK_RECOVERY);
  state.keyCreatedAt = new Date(state.kernel.startedAt - 90 * 86_400_000).toISOString();
}

async function unlock(input: Record<string, unknown>, { state, kernel }: MockContext) {
  const { vault } = state;
  if (vault.state === 'unlocked') return result({ ok: true }, kernel.head);
  if (vault.state !== 'locked' && vault.state !== 'unreadable') fail('vault.invalid_state');
  if (input.retryKeychain) {
    if (vault.method !== 'safe-storage') fail('vault.invalid_state');
    fail('vault.unreadable');
  }
  const wait = state.unlock.nextAt - kernel.now();
  if (wait > 0) throw new KodaError('rpc.rate_limited', { params: { retryAfterMs: wait } });
  const recovery = 'recoveryPassphrase' in input;
  if (!recovery && vault.method !== 'passphrase') fail('vault.invalid_state');
  const via = recovery ? 'recovery' : 'passphrase';
  try {
    await (recovery
      ? verify(state.recoveryCheck, input.recoveryPassphrase)
      : verify(state.passphraseCheck, input.passphrase));
  } catch (error) {
    const failures = ++state.unlock.failures;
    if (failures >= FREE_ATTEMPTS)
      state.unlock.nextAt =
        kernel.now() + Math.min(30_000 * 2 ** (failures - FREE_ATTEMPTS), 15 * 60_000);
    state.audit('vault.unlock_failed', null, null, { via, failures });
    throw error;
  }
  Object.assign(state.unlock, { failures: 0, nextAt: 0 });
  state.vault = { state: 'unlocked', method: vault.method };
  state.audit('vault.unlocked', null, null, { via });
  return result({ ok: true }, kernel.change('vault', null));
}

/** The native question is main's, and a browser has none: here the answer is always yes. */
function reset(ctx: MockContext) {
  const { state, kernel } = ctx;
  if (state.vault.state !== 'locked' && state.vault.state !== 'unreadable')
    fail('vault.invalid_state');
  const orphaned = secretRows(ctx).length;
  state.vault = { state: 'unlocked', method: 'safe-storage' };
  state.passphraseCheck = null;
  state.recoveryCheck = null;
  state.keyCreatedAt = kernel.iso();
  state.audit('vault.reset', null, null, { orphaned });
  return result({ orphaned }, kernel.change('vault', null));
}

async function rekey(input: Record<string, unknown>, ctx: MockContext) {
  const { state, kernel } = ctx;
  if (state.vault.state !== 'unlocked') fail('vault.locked');
  if (state.vault.method === 'passphrase' && input.passphrase === undefined)
    fail('rpc.invalid_input');
  if (state.recoveryCheck && !input.dropRecovery && input.recoveryPassphrase === undefined)
    fail('rpc.invalid_input');
  if (state.vault.method === 'passphrase') await verify(state.passphraseCheck, input.passphrase);
  if (typeof input.recoveryPassphrase === 'string') {
    if (state.recoveryCheck) await verify(state.recoveryCheck, input.recoveryPassphrase);
    else state.recoveryCheck = verifier(input.recoveryPassphrase);
  }
  if (input.dropRecovery) state.recoveryCheck = null;
  state.keyCreatedAt = kernel.iso();
  const rewrapped = secretRows(ctx).length;
  state.audit('vault.rekeyed', null, null, { rewrapped });
  return result({ ok: true, rewrapped }, kernel.change('vault', null));
}

export const vaultHandlers: MockHandlers = {
  'vault.status': (_input, ctx) => ({
    state: ctx.state.vault.state,
    method: ctx.state.vault.method,
    backend: ctx.state.vault.state === 'unlocked' ? 'mock' : null,
    recoverySet: ctx.state.recoveryCheck !== null,
    keyCreatedAt: ctx.state.keyCreatedAt,
  }),
  'vault.setup': (input, { kernel, state }) => {
    const method = str(input, 'method');
    if (state.vault.state === 'locked' || state.vault.state === 'unreadable')
      fail('vault.invalid_state');
    if (method === 'safe-storage' && state.vault.state === 'unavailable') fail('vault.unavailable');
    if (method === 'safe-storage' && state.vault.method === method)
      return result({ ok: true }, kernel.head);
    state.passphraseCheck = method === 'passphrase' ? verifier(str(input, 'passphrase')) : null;
    state.keyCreatedAt ??= kernel.iso();
    if (!state.skips?.has('vault.unlocked')) state.vault = { state: 'unlocked', method };
    state.audit('vault.setup', null, null, { method });
    return result({ ok: true }, kernel.change('vault', null));
  },
  'vault.unlock': unlock,
  'vault.setRecoveryPassphrase': (input, { kernel, state }) => {
    if (state.vault.state !== 'unlocked') fail('vault.locked');
    state.recoveryCheck = input.remove ? null : verifier(str(input, 'passphrase'));
    state.audit('vault.recovery_changed', null, null, { set: state.recoveryCheck !== null });
    return result({ ok: true }, kernel.change('vault', null));
  },
  'vault.rekey': rekey,
  'vault.reset': (_input, ctx) => reset(ctx),
};
