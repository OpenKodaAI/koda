import { Buffer } from 'node:buffer';
import * as z from 'zod';
import { CredentialKindSchema } from '@koda/contracts/link/shared';
import type { Db } from '../../db';
import { openSealed, seal, type RandomBytes } from '../../secrets';
import type { VaultKey } from './key-file';
import type { VaultEntry, VaultGrant } from './ports';

/** The rows of `host_vault` and `host_oauth_grants`, each bound to its place (L03 §5.1.1). */

const json = z.string().transform((text): unknown => JSON.parse(text));
const Scope = json.pipe(z.array(z.string()));
const Client = json.pipe(z.object({ id: z.string() }));

export interface SealedRow {
  ref: string;
  kind: string;
  key_id: Buffer;
  nonce: Buffer;
  ciphertext: Buffer;
  scope_json: string;
  expires_at: number | null;
  updated_at: number;
}
interface GrantRow {
  grant_id: string;
  token_url: string;
  client_json: string;
}
/** What is secret of a grant is sealed as one value. The client's name is not. */
const Sealed = json.pipe(
  z.object({ refreshToken: z.string(), clientSecret: z.string().optional() }),
);
export const grantValue = (refreshToken: string, clientSecret: string | undefined) =>
  JSON.stringify({ refreshToken, clientSecret });
export const readGrantValue = (value: string) => Sealed.parse(value);

/** The names of the host's own keys. `CredentialRefSchema` lets no desktop write one. */
const OWN = '#';
export const ownRef = (name: string) => `${OWN}${name}`;
const KindSchema = CredentialKindSchema.exclude(['vault-fill']);

export function createVaultRows(deps: { db: Db; namespace: string; random: RandomBytes }) {
  const { conn } = deps.db;
  const aad = (ref: string, kind: string, id: Buffer) =>
    `koda-host-vault-v1|${deps.namespace}|${ref}|${kind}|${id.toString('hex')}`;
  const all = () => conn.prepare('select * from host_vault order by ref').all() as SealedRow[];
  const scopeOf = (row: Pick<SealedRow, 'scope_json'>) => Scope.parse(row.scope_json);

  const sealed = ({ id, key }: VaultKey, ref: string, kind: string, value: string) => {
    const plain = Buffer.from(value, 'utf8');
    const made = seal(key, plain, aad(ref, kind, id), deps.random);
    plain.fill(0);
    return made;
  };

  return {
    all,
    scopeOf,
    /** The value, or null when no key that is here opens the row where it stands. */
    read(row: SealedRow, keys: readonly VaultKey[]): string | null {
      const holder = keys.find(({ id }) => id.equals(row.key_id));
      const plain = holder && openSealed(holder.key, row, aad(row.ref, row.kind, row.key_id));
      if (!plain) return null;
      const value = plain.toString('utf8');
      plain.fill(0);
      return value;
    },
    get: (ref: string) =>
      conn.prepare('select * from host_vault where ref = ?').get(ref) as SealedRow | undefined,
    write(
      key: VaultKey,
      entry: Pick<VaultEntry, 'ref' | 'scope' | 'expiresAt'> & { kind: string; value: string },
      now: number,
    ): void {
      const { nonce, ciphertext } = sealed(key, entry.ref, entry.kind, entry.value);
      conn
        .prepare(
          `insert into host_vault
             (ref, kind, key_id, nonce, ciphertext, scope_json, expires_at, updated_at)
             values (?, ?, ?, ?, ?, ?, ?, ?)
           on conflict (ref) do update set kind = excluded.kind, key_id = excluded.key_id,
             nonce = excluded.nonce, ciphertext = excluded.ciphertext,
             scope_json = excluded.scope_json, expires_at = excluded.expires_at,
             updated_at = excluded.updated_at`,
        )
        .run(
          ...([entry.ref, entry.kind, key.id, nonce, ciphertext] as const),
          ...([JSON.stringify(entry.scope), entry.expiresAt, now] as const),
        );
    },
    reseal(row: Pick<SealedRow, 'ref' | 'kind'>, key: VaultKey, value: string): void {
      const { nonce, ciphertext } = sealed(key, row.ref, row.kind, value);
      conn
        .prepare('update host_vault set key_id = ?, nonce = ?, ciphertext = ? where ref = ?')
        .run(key.id, nonce, ciphertext, row.ref);
    },
    rescope(ref: string, scope: readonly string[], now: number): void {
      conn
        .prepare('update host_vault set scope_json = ?, updated_at = ? where ref = ?')
        .run(JSON.stringify(scope), now, ref);
    },
    remove: (ref: string) => void conn.prepare('delete from host_vault where ref = ?').run(ref),
    clear: () => void conn.prepare('delete from host_vault').run(),
    list: (): VaultEntry[] =>
      all().flatMap((row) => {
        const kind = KindSchema.safeParse(row.kind);
        if (row.ref.startsWith(OWN) || !kind.success) return [];
        return {
          ...{ ref: row.ref, kind: kind.data, scope: scopeOf(row) },
          ...{ expiresAt: row.expires_at, updatedAt: row.updated_at },
        };
      }),
    /** Without its secrets, which are in the entry of `host_vault`. */
    grant(ref: string): Omit<VaultGrant, 'refreshToken'> | undefined {
      const row = conn.prepare('select * from host_oauth_grants where ref = ?').get(ref) as
        GrantRow | undefined;
      if (!row) return undefined;
      const client = Client.parse(row.client_json);
      return { ref, grantId: row.grant_id, tokenUrl: row.token_url, client };
    },
    writeGrant(grant: Omit<VaultGrant, 'refreshToken'>, accessExpiresAt: number | null): void {
      conn
        .prepare(
          `insert into host_oauth_grants (ref, grant_id, token_url, client_json, access_expires_at)
             values (?, ?, ?, ?, ?)
           on conflict (ref) do update set grant_id = excluded.grant_id,
             token_url = excluded.token_url, client_json = excluded.client_json,
             access_expires_at = excluded.access_expires_at`,
        )
        .run(
          ...([grant.ref, grant.grantId, grant.tokenUrl] as const),
          ...([JSON.stringify({ id: grant.client.id }), accessExpiresAt] as const),
        );
    },
    dropGrant: (ref: string) =>
      void conn.prepare('delete from host_oauth_grants where ref = ?').run(ref),
    accessExpires: (ref: string, at: number | null) =>
      void conn
        .prepare('update host_oauth_grants set access_expires_at = ? where ref = ?')
        .run(at, ref),
  };
}
export type VaultRows = ReturnType<typeof createVaultRows>;
