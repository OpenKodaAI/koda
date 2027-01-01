import type { Client } from './client';
import type { Window } from './pages';
import { digest, scope } from './protocol';

type Kind = 'pull' | 'issue' | 'pipeline';
/** Open entries a poll reads. A repository with more of them answers its lists live. */
export const openWindow = 300;

/**
 * What the cache cannot answer (L20 §5.12, R4071). No row: it holds the whole list. `closed`: only
 * the open entries are complete. `open`: neither is.
 */
type Gap = 'open' | 'closed';
const key = (c: Client, kind: Kind) => 'window:' + digest(scope(c.t), kind);
function gap(c: Client, kind: Kind) {
  return c.d.db.conn
    .prepare("select state from forge_objects where repo_id=? and kind='job' and key=?")
    .pluck()
    .get(c.t.repoId, key(c, kind));
}
function mark(c: Client, kind: Kind, value: Gap | null) {
  if ((gap(c, kind) ?? null) === value) return;
  c.d.db.write(({ conn }) => {
    conn
      .prepare("delete from forge_objects where repo_id=? and kind='job' and key=?")
      .run(c.t.repoId, key(c, kind));
    if (value)
      conn
        .prepare(
          "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'job',?,?,0,'{}',?)",
        )
        .run(c.t.repoId, key(c, kind), value, c.d.clock.now());
  });
}
/** True when the cache holds every entry that this list must show. */
export function complete(c: Client, kind: Kind, openOnly: boolean) {
  const missing = gap(c, kind);
  return missing === undefined || (missing === 'closed' && openOnly);
}
/** A list read outside a poll. It can reveal a gap, but it never proves that one is closed. */
export function noteWindow(c: Client, kind: Kind, openOnly: boolean, more: boolean) {
  if (more && openOnly) mark(c, kind, 'open');
  else if ((more || openOnly) && gap(c, kind) === undefined) mark(c, kind, 'closed');
}
/**
 * One page of the latest changes keeps history current. When the provider has more than that, the
 * open entries are read separately, because an old one can still be open.
 */
export async function refreshWindow(
  c: Client,
  kind: 'pull' | 'issue',
  read: (state: 'all' | 'open') => Promise<Window<{ number: number }>>,
) {
  if (!(await read('all')).more) return mark(c, kind, null);
  const { items, more } = await read('open');
  const known = c.d.db.conn
    .prepare(
      "select count(*) from forge_objects where repo_id=? and kind=? and key like ? and state in ('open','draft')",
    )
    .pluck()
    .get(c.t.repoId, kind, scope(c.t) + ':%');
  // A cached open entry that the provider no longer lists was closed before the latest changes.
  mark(c, kind, more || known !== items.length ? 'open' : 'closed');
}
export function markPipelines(c: Client, more: boolean) {
  mark(c, 'pipeline', more ? 'open' : null);
}
