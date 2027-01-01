import type { Db } from '../../db';

/**
 * Which bundle a run on a host works with (L24b §5.15). A run that began inside another one has what
 * that one was given, and a worker of the desktop has its own, also when it has a root here.
 */
const MOST = 16;

export function bundleOwner(conn: Db['conn']) {
  const find = conn
    .prepare(
      `with recursive up(id, n) as (values (?, 0) union all
         select r.parent_run_id, n + 1 from up join runs r on r.id = up.id
          where r.parent_run_id is not null and n < ${MOST})
       select l.run_id from up join link_runs l on l.run_id = up.id
        where l.bundle_json is not null order by up.n limit 1`,
    )
    .pluck();
  return (runId: string) => find.get(runId) as string | undefined;
}

/** The servers in the bundles of the runs that are not over. */
export function serversAtWork(conn: Db['conn']): string[] {
  const owner = bundleOwner(conn);
  const open = conn.prepare('select id from runs where ended_at is null').pluck().all() as string[];
  const bundles = new Set(open.map(owner));
  const servers = conn
    .prepare(
      `select json_extract(s.value, '$.id')
         from link_runs l, json_each(l.bundle_json, '$.tools.mcpServers') s where l.run_id = ?`,
    )
    .pluck();
  return [...bundles].flatMap((id) => (id === undefined ? [] : (servers.all(id) as string[])));
}
