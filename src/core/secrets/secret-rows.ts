import type { Buffer } from 'node:buffer';
import {
  AllowedOriginsSchema,
  type SecretKind,
  type SecretMeta,
  type SecretOwnerKind,
} from '@koda/contracts/entities/vault';
import type { Id } from '@koda/contracts/ids';
import type { Db } from '../db';
import { toIso } from '../kernel';

/** `secrets` rows (L02 §2.2) and their metadata view (L03 §3 `secrets.list`). */

export interface SecretRow {
  id: Id<'sec'>;
  kind: SecretKind;
  label: string;
  owner_kind: SecretOwnerKind | null;
  owner_id: string | null;
  hint: string | null;
  allowed_origins: string | null;
  requested_by_agent: Id<'agt'> | null;
  key_id: string;
  nonce: Buffer;
  ciphertext: Buffer;
  revealable: 0 | 1;
  allow_on_hosts: 0 | 1;
  status: 'ok' | 'unreadable' | 'orphaned';
  expires_at: number | null;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
  rev: number;
}

/** Kinds a user-entered value of which may be revealed or copied (L03 §5.3). */
export const REVEALABLE_KINDS: ReadonlySet<SecretKind> = new Set([
  'api-key',
  'password',
  'ssh-passphrase',
  'env',
  'webhook-secret',
]);

export const SECRETS_PAGE_SIZE = 100;

/** Stored origins are data from disk: parsed, and treated as "none allowed" when damaged. */
export function allowedOriginsOf(row: Pick<SecretRow, 'allowed_origins'>): string[] | null {
  if (row.allowed_origins === null) return null;
  try {
    const parsed = AllowedOriginsSchema.safeParse(JSON.parse(row.allowed_origins));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function toMeta(row: SecretRow): SecretMeta {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    hint: row.hint,
    ownerKind: row.owner_kind,
    ownerId: row.owner_id,
    allowedOrigins: allowedOriginsOf(row),
    requestedByAgent: row.requested_by_agent,
    status: row.status,
    revealable: row.revealable === 1,
    allowOnHosts: row.allow_on_hosts === 1,
    expiresAt: row.expires_at === null ? null : toIso(row.expires_at),
    lastUsedAt: row.last_used_at === null ? null : toIso(row.last_used_at),
    updatedAt: toIso(row.updated_at),
    rev: row.rev,
  };
}

export function createSecretRows(db: Db) {
  const byId = db.conn.prepare('select * from secrets where id = ?');
  const page = db.conn.prepare(
    `select * from secrets
      where (@ownerKind is null or owner_kind = @ownerKind)
        and (@ownerId is null or owner_id = @ownerId) and id > @cursor
      order by id limit @limit`,
  );
  return {
    get: (id: string) => byId.get(id) as SecretRow | undefined,
    list(input: {
      ownerKind?: string | undefined;
      ownerId?: string | undefined;
      cursor?: string | undefined;
    }) {
      const rows = page.all({
        ownerKind: input.ownerKind ?? null,
        ownerId: input.ownerId ?? null,
        cursor: input.cursor ?? '',
        limit: SECRETS_PAGE_SIZE + 1,
      }) as SecretRow[];
      const more = rows.length > SECRETS_PAGE_SIZE;
      const items = rows.slice(0, SECRETS_PAGE_SIZE);
      return {
        items: items.map(toMeta),
        nextCursor: more ? (items[items.length - 1]?.id ?? null) : null,
      };
    },
  };
}

export type SecretRows = ReturnType<typeof createSecretRows>;

export function refOf(id: string): `secret://${string}` {
  return `secret://${id}`;
}
