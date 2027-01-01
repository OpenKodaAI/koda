import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac } from 'node:crypto';
import type { Principal } from '@koda/contracts/principal';
import { canonicalJson, KodaError, type Clock } from '../kernel';
import type { Db, WriteTx } from '../db';
import type { IdempotencyArgs, IdempotencyStore } from './ports';

/** Rows live 24 h (L01 §5.10, L02 §5.7). */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

/**
 * The `result` of a row written in the command's transaction, before the handler returned. It
 * stays only when the process died between that commit and `record` (or the handler failed after
 * committing): the command took effect but its result is unknown.
 */
const PENDING = JSON.stringify({ $koda: 'pending' });

/** The call that claimed a key, while its handler runs (`within`). */
interface Claim {
  key: string;
  principal: Principal;
  path: string;
  inputHash: string;
  active: boolean;
  written: boolean;
}

interface Row {
  procedure: string;
  input_hash: string;
  result: string;
  created_at: number;
}

function withoutKey(input: unknown): unknown {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return input;
  const { idempotencyKey: _key, ...rest } = input as Record<string, unknown>;
  return rest;
}

export interface IdempotencyStoreDeps {
  db: Db;
  clock: Clock;
  /** Per-boot HMAC key, held only in memory (L01 §5.10, R92). */
  hmacKey: Buffer;
  /** When this boot started: rows created before it match on key, principal and procedure. */
  bootStartedAt: number;
}

/**
 * `idempotency_keys` (L01 §5.10, R92). A repeat of `(key, principal)` within 24 h returns the
 * stored result when the procedure and the HMAC of the input match, and fails
 * `idempotency.conflict` otherwise. A row of an earlier boot (its HMAC key is gone) matches on the
 * procedure alone. While a call with a key runs, a second call with the same key waits for it.
 * The interceptor never calls this store for a `sensitive` procedure.
 *
 * The row is first written inside the command's own transaction (the writer's before-commit hook,
 * for the first write the handler makes while it runs `within` its claim), then completed with
 * the result. A row left pending (crash between the two, or a handler that failed after
 * committing) answers a repeat with `idempotency.conflict`: the command is never run twice.
 */
export function createIdempotencyStore(deps: IdempotencyStoreDeps): IdempotencyStore {
  const { db, clock } = deps;
  const select = db.conn.prepare(
    'select procedure, input_hash, result, created_at from idempotency_keys where key = ? and principal = ?',
  );
  const insert = db.conn.prepare(
    `insert into idempotency_keys (key, principal, procedure, input_hash, result, created_at)
     values (?, ?, ?, ?, ?, ?)
     on conflict (key, principal) do update set procedure = excluded.procedure,
       input_hash = excluded.input_hash, result = excluded.result, created_at = excluded.created_at`,
  );
  const prune = db.conn.prepare('delete from idempotency_keys where created_at < ?');
  const claims = new AsyncLocalStorage<Claim>();
  const pending = new Map<string, Claim>();
  const inFlight = new Map<string, Promise<void>>();
  const done = new Map<string, () => void>();
  const slot = (key: string, principal: Principal) => `${principal}\u0000${key}`;

  const hash = (input: unknown): string =>
    createHmac('sha256', deps.hmacKey)
      .update(canonicalJson(withoutKey(input)))
      .digest('hex');

  const finish = (args: { key: string; principal: Principal }): void => {
    const id = slot(args.key, args.principal);
    pending.delete(id);
    done.get(id)?.();
    done.delete(id);
    inFlight.delete(id);
  };

  db.setBeforeCommit((tx: WriteTx) => {
    const claim = claims.getStore();
    if (!claim?.active || claim.written) return;
    tx.conn
      .prepare(
        `insert into idempotency_keys (key, principal, procedure, input_hash, result, created_at)
         values (?, ?, ?, ?, ?, ?)
         on conflict (key, principal) do update set procedure = excluded.procedure,
           input_hash = excluded.input_hash, result = excluded.result,
           created_at = excluded.created_at`,
      )
      .run(claim.key, claim.principal, claim.path, claim.inputHash, PENDING, clock.now());
    claim.written = true;
  });

  return {
    async lookup({ key, principal, path, input }: IdempotencyArgs) {
      const id = slot(key, principal);
      for (let wait = inFlight.get(id); wait; wait = inFlight.get(id)) await wait;
      const row = select.get(key, principal) as Row | undefined;
      if (row && row.created_at >= clock.now() - IDEMPOTENCY_TTL_MS) {
        const sameBoot = row.created_at >= deps.bootStartedAt;
        if (row.procedure !== path || (sameBoot && row.input_hash !== hash(input))) {
          throw new KodaError('idempotency.conflict');
        }
        if (row.result === PENDING) {
          throw new KodaError('idempotency.conflict', { detail: 'committed, result not recorded' });
        }
        return { result: JSON.parse(row.result) as unknown };
      }
      inFlight.set(id, new Promise<void>((resolve) => done.set(id, resolve)));
      pending.set(id, {
        key,
        principal,
        path,
        inputHash: hash(input),
        active: false,
        written: false,
      });
      return undefined;
    },
    async within(args, fn) {
      const claim = pending.get(slot(args.key, args.principal));
      if (!claim) return fn();
      claim.active = true;
      try {
        return await claims.run(claim, fn);
      } finally {
        claim.active = false;
      }
    },
    record({ key, principal, path, input, result }) {
      try {
        const now = clock.now();
        db.write(() => {
          prune.run(now - IDEMPOTENCY_TTL_MS);
          insert.run(key, principal, path, hash(input), JSON.stringify(result ?? null), now);
        });
      } finally {
        finish({ key, principal });
      }
    },
    release: finish,
  };
}
