import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { UploadResources } from './resources';
import { visibleToolImages } from './tool-images';
import { imageQuery } from './image-query';

type Image = {
  owner_id: string;
  blob_id: string;
  session_id: string;
  run_id: string | null;
  idx: number;
};
type Ref = { owner_id: string; blob_id: string };

type Conn = Pick<WriteTx['conn'], 'prepare'>;

/** Resolve a digest against current, readable blocks only, even when an old ref remains. */
export function sessionImage(conn: Conn, sessionId: string, blobId: string) {
  const candidates = conn
    .prepare(
      `select r.owner_id, m.id from blob_refs r
   join messages m on m.id=substr(r.owner_id,1,instr(r.owner_id,':')-1)
   join conversations c on c.id=m.conversation_id
   where r.blob_id=? and r.owner_kind='image_block' and m.session_id=?
   and m.status not in ('deleted','superseded') and m.branch='current' and c.deleted_at is null`,
    )
    .all(blobId, sessionId) as { id: string; owner_id: string }[];
  if (!candidates.length) return false;
  const exact = conn.prepare(
    `select 1 from (${imageQuery(true)}) where blob_id=@digest and owner_id=@owner limit 1`,
  );
  return candidates.some(
    ({ id, owner_id }) => !!exact.get({ message: id, digest: blobId, owner: owner_id }),
  );
}

export function blockImages({ db, blobs }: UploadResources) {
  const rows = db.conn.prepare(imageQuery(true));
  const stored = db.conn.prepare(
    "select owner_id,blob_id from blob_refs where owner_kind='image_block' and owner_id glob ?",
  );
  const source = db.conn.prepare(`select r.owner_id,t.tool_name,t.result_blob,t.args_blob,t.run_id
    from blob_refs r join tool_calls t on t.step_id=r.owner_id
    where r.owner_kind='tool_result' and r.blob_id=? and t.session_id=?
    and ((t.tool_name='render_block' and t.status='running' and t.run_id=?)
    or (t.integration_account_id is not null and t.status='done' and t.resolution is null)
    or exists(select 1 from (${visibleToolImages}) i join runs target on target.id=?
      and target.agent_id=i.agent_id and target.session_id=i.session_id
      where i.step_id=t.step_id and i.blob_id=r.blob_id))`);
  const legacy = db.conn
    .prepare(`select 1 from blob_refs r join tool_calls c on c.step_id=r.owner_id
    join steps s on s.id=c.step_id
    where r.owner_kind='tool_result' and r.blob_id=? and c.session_id=? and s.message_id=?
    and c.tool_name='render_block' and c.status='done' and c.resolution is null`);
  function read(message: string) {
    return rows.all({ message }) as Image[];
  }
  function attach(tx: WriteTx, row: Ref) {
    if (!blobs.resolve(row.blob_id)) throw new KodaError('blob.not_found');
    blobs.addRef(tx, row.blob_id, { kind: 'image_block', id: row.owner_id });
  }
  function remove(tx: WriteTx, row: Ref) {
    blobs.removeRef(tx, row.blob_id, { kind: 'image_block', id: row.owner_id });
  }
  function release(tx: WriteTx, message: string, from = 0) {
    for (const row of stored.all(message + ':*') as Ref[]) {
      if (Number(row.owner_id.slice(message.length + 1)) >= from) remove(tx, row);
    }
  }
  function convert(tx: WriteTx, row: Image) {
    const calls = source.all(row.blob_id, row.session_id, row.run_id, row.run_id) as {
      owner_id: string;
      tool_name: string;
      result_blob: string | null;
      args_blob: string | null;
      run_id: string;
    }[];
    if (!calls.length && !sessionImage(db.conn, row.session_id, row.blob_id))
      throw new KodaError('blob.forbidden');
    attach(tx, row);
    // Only render_block's temporary media is transferred. Tool payloads are independent owners.
    for (const call of calls)
      if (
        call.tool_name === 'render_block' &&
        call.run_id === row.run_id &&
        call.result_blob !== row.blob_id &&
        call.args_blob !== row.blob_id
      )
        blobs.removeRef(tx, row.blob_id, { kind: 'tool_result', id: call.owner_id });
  }
  function render(tx: WriteTx, message: string, index: number) {
    const stale = stored.all(message + ':' + index) as Ref[];
    const kept = new Set<string>();
    for (const row of read(message)) {
      if (row.idx !== index || kept.has(row.blob_id)) continue;
      convert(tx, row);
      kept.add(row.blob_id);
    }
    for (const row of stale) if (!kept.has(row.blob_id)) remove(tx, row);
  }
  function bind(tx: WriteTx, message: string) {
    for (const row of read(message)) attach(tx, row);
  }
  const attached = db.conn.prepare(`select 1 from message_attachments a join blob_refs r
   on r.owner_kind='attachment' and r.owner_id=a.message_id||':'||a.ord and r.blob_id=a.blob_id
   where a.message_id=? and a.blob_id=? limit 1`);
  function copy(tx: WriteTx, original: string, message: string) {
    const targets = read(message);
    if (!targets.length) return;
    const refs = new Set(
      (stored.all(original + ':*') as Ref[]).map((r) => r.owner_id + ':' + r.blob_id),
    );
    const granted = new Set<string>();
    for (const row of read(original)) {
      // A pre-M4 render may still hold its original tool result. It must be in the source session.
      if (
        refs.has(row.owner_id + ':' + row.blob_id) ||
        attached.get(original, row.blob_id) ||
        legacy.get(row.blob_id, row.session_id, original)
      )
        granted.add(row.blob_id);
    }
    for (const row of targets) {
      if (!granted.has(row.blob_id)) throw new KodaError('blob.forbidden');
      attach(tx, row);
    }
  }
  return { release, render, bind, copy };
}
