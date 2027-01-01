import { KodaError } from '../kernel';
import type { Vault } from './vault';

/**
 * `koda-core vault <command>` (L01 §5.13, L03 §5.1): a headless Core's vault is always
 * passphrase-wrapped. No key-file wrap exists for a Core's own vault, so `--key-file` (or any other
 * option) is refused as unknown (AC 28). The host entry wires this to its argv and a TTY prompt.
 */

export type VaultCliCommand = 'init' | 'change-passphrase';

/** Parses `['vault', <command>]`; anything else fails `core.invalid_config` (exit code 2). */
export function parseVaultArgs(argv: readonly string[]): VaultCliCommand {
  const [group, command, ...rest] = argv;
  if (group !== 'vault') throw new KodaError('core.invalid_config', { detail: 'expected vault' });
  if (rest.length > 0) {
    throw new KodaError('core.invalid_config', { detail: `unknown option ${rest[0] ?? ''}` });
  }
  if (command === 'init' || command === 'change-passphrase') return command;
  throw new KodaError('core.invalid_config', { detail: `unknown command ${command ?? ''}` });
}

export interface VaultCliIo {
  /** Reads a passphrase without echo; `purpose` names the prompt (message key suffix). */
  readPassphrase(purpose: 'new' | 'current'): Promise<string>;
}

/** Runs a parsed vault command against the Core's vault. */
export async function runVaultCommand(
  command: VaultCliCommand,
  vault: Vault,
  io: VaultCliIo,
): Promise<void> {
  await vault.ready();
  if (command === 'change-passphrase') {
    await vault.unlock({ passphrase: await io.readPassphrase('current') }, 'system');
  }
  await vault.setup({ method: 'passphrase', passphrase: await io.readPassphrase('new') }, 'system');
}
