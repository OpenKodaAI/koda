import type { Role } from '../entities/model';
import type { ProcedureAccess } from '../procedure-meta';

/** `accessFor` of `providers.setDefault` (L04 §3, §5.8, §5.9). Re-exported by `rpc/providers.ts`. */

/**
 * What model-policy's `loadForAccess(input)` supplies for `providers.setDefault`: whether going
 * from the role's current default to `input.modelId` is a crossing hop by L04 §5.9 (another
 * connection, brand or billing source). `false` when the role has no current default.
 */
export interface DefaultsAccessRow {
  crosses: boolean;
}

/**
 * `fast` and `title` are local-only: the explicit role choice is the consent of §5.8. `chat` and
 * `coding` need a `remote_call` approval when the change is a crossing hop. Without a stored row it
 * fails closed (`local-only`).
 */
export function setDefaultAccess(
  input: { role: Role },
  stored: DefaultsAccessRow | undefined,
): ProcedureAccess {
  if (!stored) return 'local-only';
  if (input.role === 'fast' || input.role === 'title') return 'local-only';
  return stored.crosses ? 'remote-with-approval' : 'remote-allowed';
}
