import { brandInfo } from '@koda/contracts/providers/brands';
import {
  PROVIDER_LIMITS,
  type CredentialKind,
  type PlanInput,
} from '@koda/contracts/entities/provider';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult } from '../db';
import { KodaError } from '../kernel';
import { effectiveBaseUrl, keyOriginOf, requireConnection } from './connections';
import { isUniqueViolation, providersChange, type ProvidersContext } from './context';
import { closePlanPeriod, userPlan, writePlan } from './plans';
import { watchStatus } from './status';
import type { CredentialRow } from './store';
import { assertKeyAllowed } from './urls';

/** Credential commands of L04 §3 and §5.2. */

export function requireCredential(ctx: ProvidersContext, id: string): CredentialRow {
  const row = ctx.store.credential(id);
  if (!row) throw new KodaError('provider.not_found');
  return row;
}

export interface AddCredentialInput {
  connectionId: string;
  kind: CredentialKind;
  label: string;
  secretFormId?: string | undefined;
}

/**
 * `addCredential`: the Secure Form is claimed in the transaction that creates the credential, the
 * secret owned by it (`provider`, `crd_…`; R102), `masked` taken once from the vault's hint. The
 * first credential becomes the default. `cli` is refused until L05 (M6); Google never has one.
 */
export function addCredential(
  ctx: ProvidersContext,
  input: AddCredentialInput,
): CommandResult<CredentialRow> {
  const conn = requireConnection(ctx, input.connectionId);
  const info = brandInfo(conn.brand);
  if (input.kind === 'cli') throw new KodaError('provider.subscription_unsupported');
  if (!info.credentialKinds.includes(input.kind)) {
    throw new KodaError('rpc.invalid_input', { detail: `${input.kind} for ${conn.brand}` });
  }
  if (input.kind === 'api-key') {
    if (input.secretFormId === undefined) {
      throw new KodaError('rpc.invalid_input', { detail: 'secretFormId required' });
    }
    const baseUrl = effectiveBaseUrl(conn);
    if (baseUrl !== null) assertKeyAllowed(ctx, baseUrl);
  }
  const formId = input.kind === 'api-key' ? input.secretFormId : undefined;
  // L03 §5.4, L04 §7: the key is bound in the vault to the one origin it may be sent to.
  const origin = formId === undefined ? undefined : keyOriginOf(ctx, conn);
  const status = watchStatus(ctx, conn.id);
  try {
    return ctx.db.write((tx) => {
      const existing = ctx.store.credentials(conn.id);
      if (existing.length >= PROVIDER_LIMITS.credentialsPerConnection) {
        throw new KodaError('provider.limit_reached', {
          params: { limit: PROVIDER_LIMITS.credentialsPerConnection },
        });
      }
      const lower = input.label.toLowerCase();
      if (existing.some((c) => c.label.toLowerCase() === lower)) {
        throw new KodaError('provider.label_taken');
      }
      const id = ctx.ids.next('crd');
      const now = ctx.clock.now();
      let secretId: string | null = null;
      let masked: string | null = null;
      if (formId !== undefined) {
        const refs = Object.values(
          ctx.secrets.claimForm(
            tx,
            formId,
            { ownerKind: 'provider', ownerId: id },
            { allowedOrigins: origin === undefined ? [] : [origin] },
          ),
        );
        const ref = refs[0];
        if (ref === undefined || refs.length !== 1) {
          throw new KodaError('rpc.invalid_input', { detail: 'one key field expected' });
        }
        secretId = ref.slice('secret://'.length);
        masked = ctx.secretInfo.hint(secretId);
      }
      tx.conn
        .prepare(
          `insert into provider_credentials (id, connection_id, kind, label, secret_id, masked,
             created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, conn.id, input.kind, input.label, secretId, masked, now, now);
      if (conn.default_credential_id === null && existing.length === 0) {
        tx.conn
          .prepare(
            'update provider_connections set default_credential_id = ?, updated_at = ? where id = ?',
          )
          .run(id, now, conn.id);
      }
      if (formId !== undefined && ctx.boot.okForms.delete(formId)) ctx.boot.okThisBoot.add(id);
      tx.afterCommit(() => status.settle());
      const changeSeq = ctx.feed.append(tx, [providersChange(conn.id)]);
      const row = ctx.store.credential(id);
      if (!row) throw new KodaError('core.internal', { detail: 'credential not written' });
      return { value: row, changeSeq };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new KodaError('provider.label_taken');
    throw error;
  }
}

export interface UpdateCredentialInput {
  id: string;
  label?: string | undefined;
  rotateOnLimit?: boolean | undefined;
  plan?: PlanInput | undefined;
}

export function updateCredential(
  ctx: ProvidersContext,
  input: UpdateCredentialInput,
): CommandResult<CredentialRow> {
  const row = requireCredential(ctx, input.id);
  const plan = input.plan === undefined ? undefined : userPlan(row, input.plan);
  if (input.label !== undefined) {
    const lower = input.label.toLowerCase();
    const taken = ctx.store
      .credentials(row.connection_id)
      .some((c) => c.id !== row.id && c.label.toLowerCase() === lower);
    if (taken) throw new KodaError('provider.label_taken');
  }
  try {
    return ctx.db.write((tx) => {
      const now = ctx.clock.now();
      // `rotate_on_limit` is a consent like `allowCrossing`: written `unsigned` until L03's row
      // MAC covers it at M3 (R102); the procedure is local-only.
      tx.conn
        .prepare(
          'update provider_credentials set label = ?, rotate_on_limit = ?, updated_at = ? where id = ?',
        )
        .run(
          input.label ?? row.label,
          input.rotateOnLimit === undefined ? row.rotate_on_limit : input.rotateOnLimit ? 1 : 0,
          now,
          row.id,
        );
      if (plan) writePlan(tx, row, plan, now);
      const changeSeq = ctx.feed.append(tx, [providersChange(row.connection_id)]);
      return { value: requireCredential(ctx, row.id), changeSeq };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new KodaError('provider.label_taken');
    throw error;
  }
}

export function setDefaultCredential(
  ctx: ProvidersContext,
  input: { connectionId: string; credentialId: string },
): CommandResult<string> {
  const conn = requireConnection(ctx, input.connectionId);
  const cred = requireCredential(ctx, input.credentialId);
  if (cred.connection_id !== conn.id) throw new KodaError('provider.not_found');
  const status = watchStatus(ctx, conn.id);
  return ctx.db.write((tx) => {
    tx.conn
      .prepare(
        'update provider_connections set default_credential_id = ?, updated_at = ? where id = ?',
      )
      .run(cred.id, ctx.clock.now(), conn.id);
    tx.afterCommit(() => status.settle());
    return { value: conn.id, changeSeq: ctx.feed.append(tx, [providersChange(conn.id)]) };
  });
}

/**
 * `removeCredential` (L04 §5.2): pinned by agents → `provider.in_use` unless `force`, which clears
 * the pins in the same transaction. Removing the default promotes none (the connection shows
 * "Choose a default credential"). The secret is deleted through L03; the plan period closed.
 */
export function removeCredential(
  ctx: ProvidersContext,
  input: { id: string; force?: boolean | undefined },
  principal: Principal,
): CommandResult<{ ok: true; unpinnedAgents: string[] }> {
  const row = requireCredential(ctx, input.id);
  const pins = ctx.agents.pinsOfCredential(row.id);
  if (pins.length > 0 && input.force !== true) {
    throw new KodaError('provider.in_use', {
      params: { count: pins.length, agents: pins.map((p) => p.name).join(', ') },
    });
  }
  const status = watchStatus(ctx, row.connection_id);
  return ctx.db.write((tx) => {
    const unpinned = ctx.agents.unpinCredentials(tx, [row.id], principal);
    if (row.kind === 'cli') ctx.cli?.remove(tx, row.id);
    closePlanPeriod(tx, row.id, ctx.clock.now());
    ctx.secrets.deleteOwned(tx, 'provider', row.id, principal);
    ctx.removeConsents?.(tx, [row.id], principal);
    tx.conn.prepare('delete from provider_credentials where id = ?').run(row.id);
    tx.afterCommit(() => {
      ctx.boot.okThisBoot.delete(row.id);
      status.settle();
    });
    const changeSeq = ctx.feed.append(tx, [providersChange(row.connection_id)]);
    return { value: { ok: true as const, unpinnedAgents: unpinned }, changeSeq };
  });
}
