import { ROLES, splitModelId, type Role } from '@koda/contracts/entities/model';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import type { DefaultsHooks, DirectoryModel, PolicyDirectory } from './ports';
import { chain, type ResolveDeps } from './resolve';
import { ROLE_COLUMN, type DefaultsStore } from './store';

/**
 * The hooks providers (package B) calls inside its own transactions (L04 §5.8, R99). Each changed
 * role writes the row, appends `provider.defaults_changed` and publishes `providers`, all in the
 * caller's transaction.
 */

const AGENT_ROLES: readonly Role[] = ['chat', 'coding'];

function setRoles(
  store: DefaultsStore,
  tx: WriteTx,
  principal: Principal,
  next: Partial<Record<Role, string | null>>,
): void {
  const before = store.read();
  const set: Partial<Record<(typeof ROLE_COLUMN)[Role], string | null>> = {};
  const changed = ROLES.filter((role) => role in next && next[role] !== before[role]);
  for (const role of changed) set[ROLE_COLUMN[role]] = next[role] ?? null;
  if (store.write(tx, set) === undefined) return;
  for (const role of changed) {
    store.roleChanged(tx, principal, {
      role,
      fromModelId: before[role],
      toModelId: next[role] ?? null,
    });
  }
}

/** The connection's first enabled chat `flagship`, else its first enabled chat model. */
function firstOf(dir: PolicyDirectory, connectionId: string): DirectoryModel | undefined {
  const enabled = dir
    .models(connectionId)
    .filter((m) => m.kind === 'chat' && m.enabled && m.available);
  return enabled.find((m) => m.tier === 'flagship') ?? enabled[0];
}

export function createHooks(deps: ResolveDeps & { store: DefaultsStore }): DefaultsHooks {
  const { store, dir } = deps;
  const onConnection = (modelId: string | null, connectionId: string) =>
    modelId !== null && splitModelId(modelId)?.connectionId === connectionId;
  // R99: unset `chat`/`coding` take the connection's first enabled flagship; set roles stay.
  const fillUnset = (tx: WriteTx, connectionId: string, principal: Principal): void => {
    if (!dir) return;
    const stored = store.read();
    const first = firstOf(dir, connectionId);
    if (!first) return;
    const next: Partial<Record<Role, string | null>> = {};
    for (const role of AGENT_ROLES) if (stored[role] === null) next[role] = first.id;
    setRoles(store, tx, principal, next);
  };
  return {
    onConnectionRemoved(tx, connectionId, principal) {
      const stored = store.read();
      const next: Partial<Record<Role, string | null>> = {};
      for (const role of ROLES) {
        if (!onConnection(stored[role], connectionId)) continue;
        // `fast`/`title` never move to another provider; `chat`/`coding` follow the chain.
        next[role] = AGENT_ROLES.includes(role)
          ? (chain(deps, role, connectionId)?.id ?? null)
          : null;
      }
      setRoles(store, tx, principal, next);
    },

    onFirstConnected: fillUnset,
    onModelsUsable: fillUnset,

    onModelsWithdrawn(tx, modelIds, principal) {
      const withdrawn = new Set(modelIds);
      const stored = store.read();
      const next: Partial<Record<Role, string | null>> = {};
      for (const role of ['fast', 'title'] as const) {
        const id = stored[role];
        if (id !== null && withdrawn.has(id)) next[role] = null;
      }
      setRoles(store, tx, principal, next);
    },
  };
}
