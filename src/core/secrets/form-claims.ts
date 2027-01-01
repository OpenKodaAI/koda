import {
  AllowedOriginsSchema,
  type SecretOwnerKind,
  type SecretRef,
} from '@koda/contracts/entities/vault';
import type { ChangeEntry, Db, ChangeFeed, WriteTx } from '../db';
import { KodaError, type Clock } from '../kernel';
import { distinctEntries, ownerTopic, vaultTopic, type Emitter } from './emit';
import { idOfRef, isDue, refsOf, type FormRow } from './form-rows';
import type { SecretRow } from './secret-rows';
import { secretPayload } from './secret-store';
import type { ClaimOptions } from './ports';

/**
 * `claimForm` / `peekForm` (L03 §3.1, §5.4): an owner command (L04 `providers.addCredential`, L16
 * `startConnect`, …) binds the refs of a submitted `ui` form to itself in its own transaction, so
 * nothing here opens a write of its own. `allowedOrigins` binds the refs to the origins the owner
 * will send them to (L03 §5.4; L04 §7: a provider key to its connection's origin).
 */
export function createFormClaims(deps: { db: Db; feed: ChangeFeed; clock: Clock; emit: Emitter }) {
  const byId = deps.db.conn.prepare('select * from secure_forms where id = ?');

  function submitted(formId: string): { form: FormRow; refs: Record<string, SecretRef> } {
    const form = byId.get(formId) as FormRow | undefined;
    if (!form || form.origin !== 'ui' || form.state === 'pending') {
      throw new KodaError('secure_form.not_found');
    }
    if (isDue(form, deps.clock.now()) || form.state === 'expired') {
      throw new KodaError('secure_form.expired');
    }
    if (form.state !== 'submitted' || form.claimed_by !== null) {
      throw new KodaError('secure_form.answered');
    }
    return { form, refs: refsOf(form) };
  }

  function claim(
    tx: WriteTx,
    formId: string,
    owner: { ownerKind: SecretOwnerKind; ownerId: string },
    options: ClaimOptions = {},
  ): Record<string, SecretRef> {
    const { form, refs } = submitted(formId);
    const origins = options.allowedOrigins;
    if (origins !== undefined && !AllowedOriginsSchema.safeParse(origins).success) {
      throw new KodaError('rpc.invalid_input', { detail: 'invalid: allowedOrigins' });
    }
    // The §5.4 destination binding is written with the owner: no window where the ref is owned
    // but unbound.
    const update = tx.conn.prepare(
      `update secrets set owner_kind = ?, owner_id = ?,
          allowed_origins = coalesce(?, allowed_origins), rev = rev + 1, updated_at = ?
        where id = ? and owner_kind is null`,
    );
    const select = tx.conn.prepare('select * from secrets where id = ?');
    const entries: (ChangeEntry | null)[] = [ownerTopic(owner.ownerKind, owner.ownerId)];
    for (const ref of Object.values(refs)) {
      const id = idOfRef(ref);
      update.run(
        owner.ownerKind,
        owner.ownerId,
        origins === undefined ? null : JSON.stringify(origins),
        deps.clock.now(),
        id,
      );
      const row = select.get(id) as SecretRow | undefined;
      if (row) {
        deps.emit.emit(tx, 'secret.updated', 'system', secretPayload(row), { kind: 'secret', id });
        entries.push(vaultTopic(id));
      }
    }
    tx.conn
      .prepare('update secure_forms set claimed_by = ? where id = ?')
      .run(`${owner.ownerKind}:${owner.ownerId}`, form.id);
    deps.feed.append(tx, distinctEntries(entries));
    return refs;
  }

  function bindUnbound(
    tx: WriteTx,
    owner: { ownerKind: SecretOwnerKind; ownerId: string },
    origins: readonly string[],
  ): number {
    if (!AllowedOriginsSchema.safeParse(origins).success || origins.length === 0) {
      throw new KodaError('rpc.invalid_input', { detail: 'invalid: allowedOrigins' });
    }
    const rows = tx.conn
      .prepare(
        `select * from secrets where owner_kind = ? and owner_id = ? and allowed_origins is null`,
      )
      .all(owner.ownerKind, owner.ownerId) as SecretRow[];
    if (rows.length === 0) return 0;
    const update = tx.conn.prepare(
      `update secrets set allowed_origins = ?, rev = rev + 1, updated_at = ?
        where id = ? and allowed_origins is null`,
    );
    const entries: (ChangeEntry | null)[] = [ownerTopic(owner.ownerKind, owner.ownerId)];
    for (const row of rows) {
      update.run(JSON.stringify(origins), deps.clock.now(), row.id);
      const bound = { ...row, allowed_origins: JSON.stringify(origins) };
      deps.emit.emit(tx, 'secret.updated', 'system', secretPayload(bound), {
        kind: 'secret',
        id: row.id,
      });
      entries.push(vaultTopic(row.id));
    }
    deps.feed.append(tx, distinctEntries(entries));
    return rows.length;
  }

  return { claim, bindUnbound, peek: (formId: string) => submitted(formId).refs };
}
