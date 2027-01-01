import { resetConnections } from './reset-connections';
import type { WriteTx } from '../db';
import type { ImportSanitizer } from './ports';

type Conn = WriteTx['conn'];
interface Owners {
  clearMcpReview?(conn: Conn): string[];
  clearSkillReviews(conn: Conn): void;
  clearMediaCheckpoints(conn: Conn): void;
  clearAgentReviews(conn: Conn): void;
  sanitizeUploads(conn: Conn): void;
}

/** A page cache has one owner even if two files have byte-identical HTML (R317). */
function pageOwners(conn: Conn) {
  conn
    .prepare(
      `delete from blob_derivatives as d where d.kind='page-inline' and not exists(
   select 1 from artifact_versions v join artifacts a on a.id=v.artifact_id
    join blob_refs r on r.blob_id=v.blob_id and r.owner_kind='artifact_version'
       and r.owner_id=d.params
   where v.artifact_id||':'||v.version=d.params and v.blob_id=d.source_blob_id and a.state<>'deleted'
 )`,
    )
    .run();
}

/** Rebuild the reachable subset from all surviving root kinds. Cycles of derived blobs
 * without an owner cannot make themselves reachable, even in a crafted database. */
function derivatives(conn: Conn) {
  pageOwners(conn);
  conn
    .prepare(
      `with recursive live(id) as (
   select blob_id from blob_refs where owner_kind<>'derivative'
   union select d.blob_id from blob_derivatives d join live on d.source_blob_id=live.id
   join blob_refs r on r.owner_kind='derivative' and r.blob_id=d.blob_id
     and r.owner_id=d.source_blob_id||':'||d.kind||':'||d.params
 )
 delete from blob_derivatives as d where d.source_blob_id not in (select id from live)
 or not exists (select 1 from blob_refs r where r.owner_kind='derivative' and r.blob_id=d.blob_id
     and r.owner_id=d.source_blob_id||':'||d.kind||':'||d.params)`,
    )
    .run();
  conn
    .prepare(
      `delete from blob_refs as r where r.owner_kind='derivative'
   and not exists(select 1 from blob_derivatives d where d.blob_id=r.blob_id
     and r.owner_id=d.source_blob_id||':'||d.kind||':'||d.params)`,
    )
    .run();
}

/** Run only on detached copies under the export, restore or import transaction. */
export function temporaryContentSanitizer(owners: Owners): ImportSanitizer {
  return {
    name: 'temporary-content',
    sanitize(conn) {
      const table = conn.prepare("select 1 from sqlite_schema where type='table' and name=?");
      if (table.get('kernel_meta')) owners.clearMediaCheckpoints(conn);
      if (table.get('agent_imports')) owners.clearAgentReviews(conn);
      if (table.get('blob_refs')) {
        owners.clearSkillReviews(conn);
        conn
          .prepare(
            "delete from blob_refs where owner_kind='export' and owner_id glob 'agent-import:*'",
          )
          .run();
      }
      if (table.get('uploads_pending')) {
        owners.sanitizeUploads(conn);
        derivatives(conn);
      }
      return owners.clearMcpReview ? resetConnections(conn, owners.clearMcpReview) : [];
    },
  };
}
