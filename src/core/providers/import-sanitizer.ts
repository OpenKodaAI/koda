import { isId, type Id } from '@koda/contracts/ids';
import type { WriteTx } from '../db';

/**
 * The providers contribution to `import.sanitize` (L02 §5.10, AC 41; breakdown §3 "B."). It runs
 * in the sanitizing transaction of `koda.db.next`, on an archive that is untrusted input:
 * - every credential loses its `secret_id` (the archive carries no vault secrets: the reference
 *   would point at nothing, or at a row a crafted archive planted) and becomes `untested`, so no
 *   imported key is used before the user enters it again; each one is listed in the report;
 * - every connection with a non-null `base_url` is listed in `endpoints`, so the report names each
 *   custom endpoint before a key is typed (storage-secrets #24).
 * Structurally storage's `ImportSanitizer` (compose registers it; the seal step reads `endpoints`).
 */

type Conn = WriteTx['conn'];

const hasTable = (conn: Conn, name: string) =>
  conn.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(name) !==
  undefined;

export const providersImportSanitizer = {
  name: 'providers',
  sanitize(conn: Conn): { kind: string; id: string; labelKey: string }[] {
    if (!hasTable(conn, 'provider_credentials')) return [];
    const reset = conn
      .prepare(
        `select id from provider_credentials
          where secret_id is not null or status <> 'untested' or kind = 'api-key' order by id`,
      )
      .pluck()
      .all() as string[];
    conn
      .prepare(
        `update provider_credentials set secret_id = null, status = 'untested', last_error = null,
           last_tested_at = null, latency_ms = null`,
      )
      .run();
    return reset.map((id) => ({
      kind: 'provider_credential',
      id,
      labelKey: 'providers.import.credential_reset',
    }));
  },
  endpoints(conn: Conn): { connectionId: Id<'prv'>; baseUrl: string }[] {
    if (!hasTable(conn, 'provider_connections')) return [];
    const rows = conn
      .prepare(
        'select id, base_url from provider_connections where base_url is not null order by id',
      )
      .all() as { id: string; base_url: string }[];
    // A crafted archive may hold any text: only rows the report schema accepts are listed.
    return rows.flatMap((r) =>
      isId('prv', r.id) && r.base_url.length > 0 && r.base_url.length <= 2_048
        ? [{ connectionId: r.id, baseUrl: r.base_url }]
        : [],
    );
  },
};
