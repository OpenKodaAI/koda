import type { WriteTx } from '../../db';
import type { CompactionDeps } from './deps';
import { owner } from './persist';
import { effective, RangeInfo, pruneRows } from './project';
import { session } from './session';

interface Copy {
  id: string;
  first_seq: number;
  last_seq: number;
  copied_from_id: string;
}
export function inherit(
  d: CompactionDeps,
  tx: WriteTx,
  from: string,
  to: string,
  throughSeq: number,
) {
  const s = session(d, from);
  const row = effective(d, from, throughSeq);
  const copies = tx.conn
    .prepare(
      'select id,first_seq,last_seq,copied_from_id from messages where session_id=? and copied_from_id is not null order by ord',
    )
    .all(to) as Copy[];
  const mapped = new Map(copies.map((m) => [m.copied_from_id, m]));
  const prunes = pruneRows(d, from);
  const source = tx.conn
    .prepare('select handoff_summary_blob,predecessor_session_id from sessions where id=?')
    .get(from) as { handoff_summary_blob: string | null; predecessor_session_id: string | null };
  if (!row && !source.handoff_summary_blob && !prunes.length) return;
  const id = d.ids.next('cmp');
  const info = row ? RangeInfo.parse(JSON.parse(row.reinjected)) : undefined;
  const first = info ? mapped.get(info.from) : copies[0];
  const predecessor = copies.filter((m) =>
    tx.conn
      .prepare('select 1 from messages where id=? and session_id=?')
      .get(m.copied_from_id, source.predecessor_session_id),
  );
  const through = info ? mapped.get(info.through) : predecessor.at(-7);
  const tail = info
    ? (mapped.get(info.tail) ?? copies.find((m) => m.first_seq > (through?.last_seq ?? 0)))
    : (predecessor.at(-6) ?? predecessor[0]);
  if (info && !through) return;
  const summary = row?.summary_blob ?? (row ? null : source.handoff_summary_blob),
    native = row?.native_item_blob ?? null;
  const strategy = native ? 'native' : summary ? 'summary' : row ? 'truncate' : 'prune';
  const end = through?.last_seq ?? 0;
  const boundary = native || strategy === 'prune' ? null : end;
  const reinjected = JSON.stringify({
    from: first?.id ?? '',
    through: through?.id ?? '',
    tail: tail?.id ?? '',
    start: first?.first_seq ?? 0,
    end,
    items: info?.items ?? [],
  });
  const tainted = !!row?.tainted || d.taint.state(from) === 'tainted';
  const now = d.clock.now();
  tx.conn
    .prepare(
      `insert into compactions(id,session_id,trigger,strategy,status,boundary_seq,tail_from_seq,copied_from_id,tokens_before,tokens_after,summary_blob,native_item_blob,native_provider,reinjected,tainted,created_at,finished_at)
 values(?,?,'inherited',?,'applied',?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      to,
      strategy,
      boundary,
      tail?.first_seq ?? null,
      row?.id ?? null,
      s.used_tokens ?? 0,
      s.used_tokens ?? 0,
      summary,
      native,
      row?.native_provider ?? null,
      reinjected,
      Number(tainted),
      now,
      now,
    );
  for (const blob of [summary, native]) if (blob) d.blobs.addRef(tx, blob, owner(id));
  if (boundary !== null)
    tx.conn.prepare('update sessions set compaction_boundary_seq=? where id=?').run(boundary, to);
  const add = tx.conn.prepare(
    'insert into context_prunes(session_id,kind,ref_id,compaction_id,tokens_freed) values(?,?,?,?,?)',
  );
  for (const p of prunes) {
    const [msg, ord] = p.ref.split(':');
    const copy = mapped.get(msg!);
    if (copy) add.run(to, p.kind, copy.id + (ord ? ':' + ord : ''), id, p.tokens);
  }
}
