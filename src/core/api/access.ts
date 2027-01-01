import {
  isAtLeastAsStrict,
  isScopeAtLeast,
  type DeviceScope,
  type ProcedureAccess,
  type ResolvedProcedureMeta,
} from '@koda/contracts/procedure-meta';
import { principalKind, type Principal } from '@koda/contracts/principal';
import type { ProcedurePath } from '@koda/contracts/rpc';
import { KodaError } from '../kernel';
import type { RpcGuards } from './ports';

/** Why a call was refused; the `reason` param of `rpc.forbidden` (L01 §5.9). */
export type ForbiddenReason = 'local_only' | 'scope' | 'principal' | 'approval' | 'contract';

function forbidden(reason: ForbiddenReason): KodaError {
  return new KodaError('rpc.forbidden', { params: { reason } });
}

/** The only procedures main's bridge-internal client (principal `system`) may call (L01 §5.9). */
const SYSTEM_PROCEDURES: ReadonlySet<string> = new Set(['feed.changes', 'settings.all']);

/**
 * Applies an access tag to a remote (`device:`/`host:`) principal (L01 §5.9 table). True: the call
 * waits behind a `remote_call` approval (L09, L24 §3.4). Only a device can ask for one, so a host is
 * refused.
 */
function applyTag(tag: ProcedureAccess, principal: Principal, guards: RpcGuards): boolean {
  if (tag === 'local-only') throw forbidden('local_only');
  if (tag !== 'remote-with-approval') return false;
  if (!guards.devices || principalKind(principal) !== 'device') throw forbidden('approval');
  return true;
}

function requireScope(guards: RpcGuards, principal: Principal, scope: DeviceScope | null): void {
  if (scope === null || !guards.scopes.scopesOf(principal).includes(scope)) {
    throw forbidden('scope');
  }
}

/**
 * The checks that run before input parsing (L01 §5.9): the principal kind, the base `access` tag
 * and the static device or host `scope`. Throws `rpc.forbidden`. Returns whether the call still
 * needs the parsed-input checks of `authorizeInput`.
 */
export function authorizeCall(
  path: string,
  meta: ResolvedProcedureMeta,
  principal: Principal,
  guards: RpcGuards,
): boolean {
  switch (principalKind(principal)) {
    case 'local-desktop':
      return false;
    case 'system':
      if (!SYSTEM_PROCEDURES.has(path)) throw forbidden('principal');
      return false;
    case 'pairing':
      if (!meta.principals.includes('pairing') || guards.room?.pairing(path) === false)
        throw forbidden('principal');
      return false;
    case 'webhook':
    case 'agent':
      throw forbidden('principal');
    case 'device':
    case 'host': {
      const asks = applyTag(meta.access, principal, guards);
      const scope = guards.room ? (guards.room.device(path) ?? null) : meta.scope;
      if (guards.room && scope === null) throw forbidden('principal');
      requireScope(guards, principal, scope);
      return asks || meta.accessFor !== null || meta.scopeFor !== null;
    }
  }
}

/**
 * The checks on parsed input for a remote principal (L01 §3.2, §5.9): `scopeFor` (devices only)
 * replaces the static scope; `accessFor` tightens the tag with the owner's stored row. True: the
 * person has to be asked first. A
 * `scopeFor` or `accessFor` result weaker than the static one is a contract bug and fails closed.
 */
export async function authorizeInput(
  path: ProcedurePath,
  meta: ResolvedProcedureMeta,
  principal: Principal,
  input: unknown,
  guards: RpcGuards,
): Promise<boolean> {
  if (!guards.room && meta.scopeFor && meta.scope && principalKind(principal) === 'device') {
    const scope = meta.scopeFor(input, principal);
    if (!isScopeAtLeast(scope, meta.scope)) throw forbidden('contract');
    requireScope(guards, principal, scope);
  }
  if (!meta.accessFor) return applyTag(meta.access, principal, guards);
  const stored = await guards.accessLoader.load(path, input, principal);
  const tag = meta.accessFor(input, stored, principal);
  if (!isAtLeastAsStrict(tag, meta.access)) throw forbidden('contract');
  return applyTag(tag, principal, guards);
}
