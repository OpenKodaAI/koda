import { useCallback, useEffect, useRef, useState } from 'react';
import { runCommand, useQuery, type QueryStatus } from '@/services';

/**
 * Where onboarding's step 2 stands with the vault (L26 §4.1):
 * - `checking`: reading `vault.status`, or setting up the OS-keyring key;
 * - `ready`: key fields may show;
 * - `passphrase`: no OS keyring; the passphrase card comes first;
 * - `later`: the user put the passphrase off, so the step stores nothing.
 */
export type VaultGateState = 'checking' | 'ready' | 'passphrase' | 'later';

export interface VaultGate {
  state: VaultGateState;
  /** `vault.setup({ method: 'passphrase' })`; rejects with the Core's error. */
  setPassphrase: (passphrase: string) => Promise<void>;
  later: () => void;
}

export function useVaultGate(): VaultGate {
  const status = useQuery('vault.status', {});
  const [settled, setSettled] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const setupSent = useRef(false);
  const vault = status.data?.state;

  // `uninitialized` with an OS keyring: create the key (a no-op when it exists, L03 §4.1).
  useEffect(() => {
    if (vault !== 'uninitialized' || setupSent.current) return;
    setupSent.current = true;
    runCommand('vault.setup', { method: 'safe-storage' }).then(
      () => setSettled(true),
      () => setSettled(true),
    );
  }, [vault]);

  const setPassphrase = useCallback(async (passphrase: string) => {
    await runCommand('vault.setup', { method: 'passphrase', passphrase });
    setSettled(true);
  }, []);
  const later = useCallback(() => setDeferred(true), []);

  return { state: gateState(status.status, vault, settled, deferred), setPassphrase, later };
}

function gateState(
  query: QueryStatus,
  vault: string | undefined,
  settled: boolean,
  deferred: boolean,
): VaultGateState {
  if (settled) return 'ready';
  // A Core that does not serve the vault (or cannot answer) leaves the step as it was.
  if (query === 'unavailable' || query === 'error') return 'ready';
  if (vault === undefined || vault === 'uninitialized') return 'checking';
  if (vault === 'unavailable') return deferred ? 'later' : 'passphrase';
  return 'ready';
}
