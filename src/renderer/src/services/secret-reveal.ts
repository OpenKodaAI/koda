import { KodaError } from '@koda/contracts/errors';
import { runCommand } from './data/hooks';
import { readQuery } from './data/read';
import { ON_MOCK_CORE } from './demo';
import { KODA_TARGET } from './target';

/**
 * Revealing a saved provider key (L03 §5.3): `secrets.reveal` is `local-desktop` only, behind a
 * native confirm main shows (a renderer cannot answer it), 5 per minute, audited. The value is the
 * return value of this call and nothing else: `secrets.reveal` is `sensitive`, so the data layer
 * neither caches, queues nor resends it, and the caller keeps it in transient component state
 * that it clears after {@link REVEAL_MS}.
 */

/** The UI hides a revealed value after 30 s (L03 §5.3). */
export const REVEAL_MS = 30_000;

/**
 * Whether this window may offer Reveal: the desktop app (its principal is `local-desktop`) or the
 * web mock (which reveals its fixture key). A device (PWA) or a browser attached to a Core over the
 * dev socket is never `local-desktop`, so the control is not shown there.
 */
export const REVEAL_OFFERED = KODA_TARGET === 'desktop' || ON_MOCK_CORE;

/** The vault entry holding a credential's key (`ownerKind: 'provider'`, owner = the credential). */
async function secretOf(credentialId: string): Promise<string> {
  const page = await readQuery('secrets.list', { ownerKind: 'provider', ownerId: credentialId });
  const entry = page.items.find((item) => item.revealable);
  if (!entry) throw new KodaError('secret.not_revealable');
  return entry.id;
}

/** Asks the Core for a credential's key; rejects `rpc.cancelled` when the user declines. */
export async function revealCredentialKey(credentialId: string): Promise<string> {
  const id = await secretOf(credentialId);
  const { value } = await runCommand('secrets.reveal', { id: id as `sec_${string}` });
  return value;
}
