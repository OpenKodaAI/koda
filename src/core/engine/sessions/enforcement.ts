import * as z from 'zod';
import { RuntimeAckRowsSchema } from '@koda/contracts/entities/runtime-access';
import { ENFORCEMENT_ROWS } from '@koda/contracts/entities/runtime';

const active = "select id from sessions where conversation_id=conversations.id and status='active'";
/**
 * What Koda does not enforce in a session with full access (L05 §5.15.3). A session of this computer
 * has it at its process. For one on a host with a Core it is what the person accepted for that host,
 * while its newest run has full access.
 */
export function markerColumn(scope: 'session' | 'conversation') {
  const id = scope === 'session' ? 's.id' : '(' + active + ')';
  return `(select json_group_array(m.rows) from (
    select r.unenforced_json as rows from runtime_sessions r
     where r.session_id=${id} and r.permission_mode='full-access' and r.runtime!='native'
    union all
    select a.rows_json from runs r join host_runs h on h.run_id=r.id
      join runtime_full_access_acks a
        on a.runtime=r.runtime and a.target_key=h.host_id and a.revoked_at is null
     where r.permission_mode='full-access' and r.runtime!='native'
       and r.id=(select o.run_id from host_runs o join runs n on n.id=o.run_id
                  where o.session_id=${id} order by n.queued_at desc, n.id desc limit 1)
   ) m) as uncovered_rows`;
}
const lists = z.array(z.string());
export function uncoveredKeys(text: string) {
  if (text === '[]') return [];
  const rows = lists
    .parse(JSON.parse(text))
    .flatMap((item) => RuntimeAckRowsSchema.parse(JSON.parse(item)));
  const keys = new Set(rows.map((row) => row.key));
  return ENFORCEMENT_ROWS.filter((key) => keys.has(key));
}
