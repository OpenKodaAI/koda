import type { WriteTx } from '../db';
import { pausedManifest } from './import-routines';
import { readCursor } from './queries';
import { expired, type AgentTransferService, type TransferContext } from './transfer-ports';
import { release, type Stage } from './transfer-stage';

function invalidate(t: TransferContext, tx: WriteTx) {
  t.agents.feed.append(tx, [{ topic: 'agents', entityId: null, op: 'invalidate' }]);
}

function closeReview(
  tx: WriteTx,
  id: string,
  state: 'committed' | 'discarded' | 'expired',
  manifest = '{}',
) {
  tx.conn
    .prepare(
      `update agent_imports set state=?,client_id='',job_id=null,staging_dir='',review='{}',manifest=?
  where id=? and state='staged'`,
    )
    .run(state, manifest, id);
}

/** The data directory's tmp tree has already been swept. No path from an old row is trusted. */
function expirePreviousBoot(t: TransferContext) {
  t.history.discardUnpublished();
  t.agents.db.write((tx) => {
    const stale = tx.conn
      .prepare("select id from agent_imports where state='staged'")
      .pluck()
      .all();
    const transient = tx.conn
      .prepare(`select owner_kind kind,owner_id id,blob_id blob from blob_refs
      where (owner_kind='export' and owner_id glob 'agent-import:*')
      or (owner_kind='skill_file' and exists(select 1 from agent_imports i
           where i.state='staged' and instr(owner_id,'review:'||i.id||':text:')=1))`);
    for (const row of transient.all() as {
      kind: 'export' | 'skill_file';
      id: string;
      blob: string;
    }[])
      t.blobs.removeRef(tx, row.blob, { kind: row.kind, id: row.id });
    for (const id of stale) closeReview(tx, String(id), 'expired');
    if (stale.length) invalidate(t, tx);
  });
}

export function createReviews(t: TransferContext) {
  const { db, clock } = t.agents;
  const active = new Map<string, Stage>();
  let closed = false;
  expirePreviousBoot(t);

  function publish(items: Stage[]) {
    if (closed) expired();
    db.write((tx) => {
      const insert = tx.conn
        .prepare(`insert into agent_imports(id,client_id,job_id,staging_dir,manifest,review,created_at,expires_at)
       values(?,?,?,?,?,?,?,?)`);
      for (const s of items) {
        if (s.expires <= clock.now()) expired();
        s.refs.publish(tx);
        insert.run(
          s.id,
          s.client,
          s.shown.jobId ?? null,
          s.tree.dir,
          s.manifest,
          s.review,
          s.created,
          s.expires,
        );
      }
      invalidate(t, tx);
    });
    for (const s of items) active.set(s.id, s);
  }

  function abandon(items: Stage[]) {
    try {
      db.write((tx) => {
        for (const s of items) s.refs.unpin(tx);
      });
    } finally {
      for (const s of items) release(s);
    }
  }

  function same(s: Stage) {
    return !!db.conn
      .prepare(
        `select 1 from agent_imports where id=? and client_id=? and job_id is ?
      and staging_dir=? and manifest=? and review=? and created_at=? and expires_at=? and state='staged'`,
      )
      .get(
        s.id,
        s.client,
        s.shown.jobId ?? null,
        s.tree.dir,
        s.manifest,
        s.review,
        s.created,
        s.expires,
      );
  }
  function get(id: string, client: string) {
    const s = active.get(id);
    if (!s || s.client !== client || s.expires <= clock.now() || !same(s)) expired();
    return s;
  }
  function finish(tx: WriteTx, s: Stage, agentId?: string) {
    if (agentId) closeReview(tx, s.id, 'committed', pausedManifest(agentId, s.agent.routines));
    else closeReview(tx, s.id, s.expires <= clock.now() ? 'expired' : 'discarded');
    s.refs.unpin(tx);
    invalidate(t, tx);
    tx.afterCommit(() => {
      active.delete(s.id);
      release(s);
    });
  }
  function discard(s: Stage) {
    if (active.get(s.id) === s) db.write((tx) => finish(tx, s));
  }
  function expire() {
    for (const s of active.values()) if (s.expires <= clock.now()) discard(s);
  }
  function page(
    { jobId, cursor, limit }: Parameters<AgentTransferService['importReviews']>[0],
    client: string,
  ) {
    const after = readCursor(cursor) ?? { n: -1, id: '' };
    const rows = db.conn
      .prepare(
        `select id from agent_imports where client_id=? and state='staged'
      and (? is null or job_id=?) and expires_at>? and (created_at,id)>(?,?)
      order by created_at,id limit ?`,
      )
      .pluck()
      .all(client, jobId ?? null, jobId ?? null, clock.now(), after.n, after.id, limit + 1);
    const items = rows.slice(0, limit).map((id) => get(String(id), client));
    const last = items.at(-1);
    return {
      items: items.map((s) => structuredClone(s.shown)),
      nextCursor: rows.length > limit && last ? last.created + ':' + last.id : null,
    };
  }
  function close() {
    closed = true;
    for (const s of active.values()) release(s);
    active.clear();
  }
  return { publish, abandon, page, get, finish, discard, expire, close };
}
export type Reviews = ReturnType<typeof createReviews>;
