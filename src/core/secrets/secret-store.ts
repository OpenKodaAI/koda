import {
  SecretRefSchema,
  type SecretKind,
  type SecretOwnerKind,
  type SecretRef,
} from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import type { ChangeFeed, ChangeEntry, Db, WriteTx } from '../db';
import { KodaError, type Clock, type IdGenerator } from '../kernel';
import { computerTokens } from './computer-token';
import { hintFor } from './crypto';
import { distinctEntries, ownerTopic, vaultTopic, type Emitter } from './emit';
import { parseLoginValue } from './login-value';
import type { ResolveOptions, SecretRedactor } from './ports';
import { checkValueSize, originAllowed, type SecretCipher } from './secret-cipher';
import {
  REVEALABLE_KINDS,
  allowedOriginsOf,
  createSecretRows,
  refOf,
  type SecretRow,
} from './secret-rows';
import type { Vault } from './vault';

/**
 * The secret store (L03 §3, §5.3): `secrets.list/set/delete` and the in-Core ports `resolve`,
 * `resolveForSpawn` and `deleteOwned`. Values are encrypted on write and decrypted only at the
 * point of use; every value written or resolved is primed into the redactor.
 */

type ClientInput = KodaInputs['secrets']['set'];
/** The Core also writes what no client may: a `token` of this computer (L03 §5.3). */
export type SetInput = Omit<ClientInput, 'kind' | 'ownerKind'> & {
  kind: SecretKind;
  ownerKind?: SecretOwnerKind | undefined;
};

/** Owners with their own lifecycle: they remove their secrets with `deleteOwned` (L03 §5.3). */
const OWNERS_THAT_HOLD: ReadonlySet<string> = new Set([
  'provider',
  'account',
  'mcp',
  'host',
  'automation',
  'remote',
]);

export interface StoreDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  emit: Emitter;
  vault: Vault;
  cipher: SecretCipher;
  redactor: SecretRedactor;
}

export function secretPayload(
  row: Pick<SecretRow, 'id' | 'kind' | 'label' | 'owner_kind' | 'owner_id'>,
) {
  return {
    secretId: row.id,
    kind: row.kind,
    label: row.label,
    ownerKind: row.owner_kind,
    ownerId: row.owner_id,
  };
}

export function createSecretStore(deps: StoreDeps) {
  const rows = createSecretRows(deps.db);
  const { db, feed, clock, emit, cipher, redactor } = deps;

  /**
   * `resolve` is a point-of-use port: an owner may call it inside its own transaction. Its
   * `last_used_at` write then joins that transaction instead of opening a nested one.
   */
  const sideWrite = (fn: (tx: WriteTx) => void): void => {
    if (db.conn.inTransaction) {
      // Neither side write registers a commit hook; refuse one rather than run it early.
      fn({
        conn: db.conn,
        afterCommit: () => {
          throw new KodaError('core.internal', { detail: 'afterCommit in a joined write' });
        },
      });
    } else {
      db.write(fn);
    }
  };

  /**
   * A write about a refusal (an audit event): inside an owner's transaction it runs once that
   * transaction has ended, so the owner's rollback on the very error thrown here cannot undo it.
   */
  const refusalWrite = (fn: (tx: WriteTx) => void): void => {
    if (db.conn.inTransaction) db.whenIdle(() => db.write(fn));
    else db.write(fn);
  };

  const require = (id: string): SecretRow => {
    const row = rows.get(id);
    if (!row) throw new KodaError('secret.not_found');
    return row;
  };

  function validate(input: SetInput): void {
    checkValueSize(input.value);
    if ((input.ownerKind === undefined) !== (input.ownerId === undefined)) {
      throw new KodaError('rpc.invalid_input', { detail: 'invalid: ownerKind, ownerId' });
    }
    if (input.kind === 'login') {
      if (!parseLoginValue(input.value)) {
        throw new KodaError('rpc.invalid_input', { detail: 'invalid: value' });
      }
      if (!input.allowedOrigins || input.allowedOrigins.length === 0) {
        throw new KodaError('rpc.invalid_input', { detail: 'invalid: allowedOrigins' });
      }
    }
  }

  function set(input: SetInput, principal: Principal): KodaOutputs['secrets']['set'] {
    deps.vault.requireUnlocked();
    validate(input);
    const existing = input.id === undefined ? undefined : require(input.id);
    if (existing && input.expectedRev !== undefined && existing.rev !== input.expectedRev) {
      throw new KodaError('db.conflict', { params: { rev: existing.rev } });
    }
    const id = existing?.id ?? deps.ids.next('sec');
    const hint = hintFor(input.kind, input.value);
    const ownerKind = input.ownerKind ?? existing?.owner_kind ?? null;
    const ownerId = input.ownerId ?? existing?.owner_id ?? null;
    const origins = input.allowedOrigins ?? allowedOriginsOf(existing ?? { allowed_origins: null });
    const sealed = cipher.seal(id, input.kind, input.value);
    const now = clock.now();
    const changeSeq = db.write((tx) => {
      const values = {
        id,
        kind: input.kind,
        label: input.label,
        ownerKind,
        ownerId,
        hint,
        origins: origins ? JSON.stringify(origins) : null,
        keyId: sealed.keyId,
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        revealable: REVEALABLE_KINDS.has(input.kind) ? 1 : 0,
        now,
        rev: existing?.rev ?? 0,
      };
      if (existing) {
        const changed = tx.conn
          .prepare(
            `update secrets set kind = @kind, label = @label, owner_kind = @ownerKind,
               owner_id = @ownerId, hint = @hint, allowed_origins = @origins, key_id = @keyId,
               nonce = @nonce, ciphertext = @ciphertext, revealable = @revealable, status = 'ok',
               allow_on_hosts = iif(@kind = 'login', allow_on_hosts, 0),
               updated_at = @now, rev = rev + 1
             where id = @id and rev = @rev`,
          )
          .run(values).changes;
        if (changed === 0) throw new KodaError('db.conflict');
      } else {
        tx.conn
          .prepare(
            `insert into secrets (id, kind, label, owner_kind, owner_id, hint, allowed_origins,
               key_id, nonce, ciphertext, revealable, created_at, updated_at)
             values (@id, @kind, @label, @ownerKind, @ownerId, @hint, @origins, @keyId, @nonce,
               @ciphertext, @revealable, @now, @now)`,
          )
          .run(values);
      }
      const payload = { secretId: id, kind: input.kind, label: input.label, ownerKind, ownerId };
      emit.emit(tx, existing ? 'secret.updated' : 'secret.created', principal, payload, {
        kind: 'secret',
        id,
      });
      return feed.append(
        tx,
        distinctEntries([
          vaultTopic(id),
          ownerTopic(ownerKind, ownerId),
          existing ? ownerTopic(existing.owner_kind, existing.owner_id) : null,
        ]),
      );
    });
    redactor.addSecret(id, input.label, input.kind, input.value);
    return { value: { ref: refOf(id), hint }, changeSeq };
  }

  function remove(tx: WriteTx, row: SecretRow, principal: Principal): ChangeEntry[] {
    tx.conn.prepare('delete from secrets where id = ?').run(row.id);
    emit.emit(tx, 'secret.deleted', principal, secretPayload(row), { kind: 'secret', id: row.id });
    tx.afterCommit(() => redactor.removeSecret(row.id));
    return [
      { topic: 'vault', entityId: row.id, op: 'delete' },
      ownerTopic(row.owner_kind, row.owner_id),
    ].filter((e): e is ChangeEntry => e !== null);
  }

  function deleteSecret(id: string, principal: Principal): KodaOutputs['secrets']['delete'] {
    const row = require(id);
    if (row.owner_kind !== null && OWNERS_THAT_HOLD.has(row.owner_kind)) {
      throw new KodaError('secret.in_use', { params: { ownerKind: row.owner_kind } });
    }
    const changeSeq = db.write((tx) => feed.append(tx, remove(tx, row, principal)));
    return { value: { ok: true }, changeSeq };
  }

  function deleteOwned(
    tx: WriteTx,
    ownerKind: SecretOwnerKind,
    ownerId: string,
    principal: Principal,
    keep: readonly string[] = [],
  ): number {
    const all = tx.conn
      .prepare('select * from secrets where owner_kind = ? and owner_id = ?')
      .all(ownerKind, ownerId) as SecretRow[];
    const owned = all.filter(({ id }) => !keep.includes(refOf(id)));
    const entries = owned.flatMap((row) => remove(tx, row, principal));
    if (entries.length > 0) feed.append(tx, distinctEntries(entries));
    return owned.length;
  }

  function resolve(ref: SecretRef, options: ResolveOptions = {}): string {
    const parsed = SecretRefSchema.safeParse(ref);
    if (!parsed.success) throw new KodaError('secret.not_found');
    const row = require(parsed.data.slice('secret://'.length));
    deps.vault.requireUnlocked();
    if (row.requested_by_agent !== null && row.requested_by_agent !== options.agentId) {
      throw new KodaError('secret.wrong_agent');
    }
    const origins = allowedOriginsOf(row);
    if (origins !== null) {
      const target = options.targetOrigin;
      if (target === undefined || !originAllowed(origins, target)) {
        refusalWrite((tx) =>
          emit.emit(tx, 'secret.origin_mismatch', 'system', {
            ...secretPayload(row),
            targetOrigin: (target ?? '').slice(0, 512),
            allowedOrigins: origins,
          }),
        );
        throw new KodaError('secret.origin_mismatch');
      }
    }
    const value = cipher.read(row);
    sideWrite((tx) => {
      tx.conn.prepare('update secrets set last_used_at = ? where id = ?').run(clock.now(), row.id);
    });
    redactor.addSecret(row.id, row.label, row.kind, value);
    return value;
  }

  function resolveForSpawn(refs: Record<string, SecretRef>, options: { childId: string }) {
    const env: Record<string, string> = {};
    for (const [name, ref] of Object.entries(refs)) env[name] = resolve(ref);
    redactor.prime(`child:${options.childId}`, Object.values(env));
    return env;
  }

  return {
    rows,
    require,
    set,
    ...computerTokens(db, set),
    deleteSecret,
    deleteOwned,
    resolve,
    resolveForSpawn,
  };
}

export type SecretStoreImpl = ReturnType<typeof createSecretStore>;
