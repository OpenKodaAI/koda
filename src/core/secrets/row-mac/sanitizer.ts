import type Database from 'better-sqlite3';
import { createCoveredRows, type CoveredRows } from '../covered-rows';
import { dataEpochOf, sealCovered, sealable } from './seal';

/**
 * `import.sanitize` and the foreign restore over `COVERED_ROWS` (L02 §5.8, §5.10; L03 §5.14
 * lifecycle): run in the sanitizing transaction of `koda.db.next`, after storage has written the
 * replacement's `data.epoch`. Applies the registry reset actions, then the sealing step with the
 * `reset` marker in the local anchor; `runtime_disclosures` and the
 * user rows of `media_allowlist` are reset too (not MAC-covered). A staged database older than the
 * row MAC is left to the boot seal after its migrations (R104).
 */

export interface CoveredSanitizerItem {
  kind: string;
  id: string;
  labelKey: string;
}

/** Message key of a covered row an import or restore reset (strings in the report). */
export const COVERED_RESET_LABEL = 'storage.import.covered_reset';

export function createCoveredSanitizer(deps: {
  registry: CoveredRows;
  now(): number;
  externalAnchor?(stateHash: string, dataEpoch: string): void;
}) {
  return {
    name: 'covered-rows',
    sanitize(conn: Database.Database): CoveredSanitizerItem[] {
      const items = resetUnsigned(conn);
      // A known M3–M5 archive predates some grants. Seal the tables it already carries
      // before the replacement can be published, preserving the reset report.
      const registry = createCoveredRows();
      for (const entry of deps.registry.entries()) {
        if (tableExists(conn, entry.table)) registry.register(entry);
      }
      if (!registry.get('guardrail_state') || !sealable(conn, registry)) return items;
      const dataEpoch = dataEpochOf(conn);
      if (dataEpoch === undefined) return items;
      const { stateHash, sealed } = sealCovered(conn, registry, {
        dataEpoch,
        anchor: deps.externalAnchor ? 'external' : 'meta',
        at: deps.now(),
      });
      deps.externalAnchor?.(stateHash, dataEpoch);
      for (const row of sealed) {
        const folder = row.table === 'trusted_folders';
        items.push({
          kind: folder ? 'trusted_folder' : row.table,
          id: (row.key || '-').slice(0, 256),
          labelKey: folder ? 'storage.import.trust_cleared' : COVERED_RESET_LABEL,
        });
      }
      return items;
    },
  };
}

/** What the person allowed that carries no signature: nothing can show who wrote it. */
export function resetUnsigned(conn: Database.Database): CoveredSanitizerItem[] {
  if (tableExists(conn, 'runtime_disclosures'))
    conn.prepare('delete from runtime_disclosures').run();
  if (!tableExists(conn, 'media_allowlist')) return [];
  const hosts = conn
    .prepare("select host from media_allowlist where source = 'user'")
    .pluck()
    .all() as string[];
  conn.prepare("delete from media_allowlist where source = 'user'").run();
  return hosts.map((host) => ({
    kind: 'media_host',
    id: host.slice(0, 256),
    labelKey: 'storage.import.media_removed',
  }));
}

function tableExists(conn: Database.Database, name: string): boolean {
  return (
    conn.prepare("select 1 from sqlite_schema where type = 'table' and name = ?").get(name) !==
    undefined
  );
}
