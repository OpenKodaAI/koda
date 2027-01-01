import { refreshProposal } from './proposals';
import type { ContextService, ContextCaller } from '@koda/contracts/rpc/context-service';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import type { WriteTx } from '../db';
import type { ImportNote, ImportReview, MemoryDeps, Text } from './ports';
import { settle, clearAgent, counts, erase, insert, replaceText, updated } from './mutations';
import { agent, detail, list, requireRow, revisions, textOf, view, type Row } from './rows';

type Library = Pick<
  ContextService<'memory'>,
  | 'list'
  | 'get'
  | 'counts'
  | 'create'
  | 'update'
  | 'delete'
  | 'clear'
  | 'restoreRevision'
  | 'reviewImported'
>;

export function local(caller: ContextCaller) {
  if (caller.principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
}
export function importNotes(
  d: MemoryDeps,
  tx: WriteTx,
  agentId: string,
  notes: readonly ImportNote[],
  review: ImportReview = { accept: [], pin: [] },
) {
  agent(tx.conn, agentId);
  const ids: Row['id'][] = [];
  let dropped = 0;
  const accepted = new Set(review.accept),
    pins = new Set(review.pin);
  for (const [i, note] of notes.entries()) {
    if (note.scope === 'workspace') {
      dropped++;
      continue;
    }
    const active = accepted.has(i);
    try {
      const { row } = insert(
        d,
        tx,
        {
          ...textOf(note),
          owner: agentId,
          source: 'import',
          tainted: true,
          pending: !active,
          pin: active && pins.has(i),
          reviewed: active,
        },
        'local-desktop',
      );
      ids.push(row.id);
    } catch (e) {
      if (
        !(e instanceof KodaError) ||
        ![
          'memory.invalid',
          'memory.limit_reached',
          'memory.pin_limit',
          'memory.duplicate',
          'memory.contains_secret',
        ].includes(e.code)
      )
        throw e;
      dropped++;
    }
  }
  return { ids, dropped };
}
function edit(
  d: MemoryDeps,
  tx: WriteTx,
  r: Row,
  by: Principal,
  patch: { [K in keyof Text]?: Text[K] | undefined } & {
    pinned?: boolean | undefined;
    reviewed?: boolean | undefined;
  },
) {
  const changed =
    patch.title !== undefined || patch.content !== undefined || patch.kind !== undefined;
  if (changed) {
    const text = {
      title: patch.title ?? r.title,
      content: patch.content ?? r.content,
      kind: patch.kind ?? r.kind,
    };
    replaceText(d, tx, r, text, 'user');
    if (r.status === 'active')
      tx.conn.prepare("UPDATE memories SET source='user',tainted=0 WHERE id=?").run(r.id);
  }
  if (patch.pinned !== undefined) {
    if (r.status !== 'active') throw new KodaError('memory.invalid');
    if (patch.pinned && !r.pinned && counts(tx.conn, r.agent_id).pinned >= 20)
      throw new KodaError('memory.pin_limit');
    tx.conn.prepare('UPDATE memories SET pinned=? WHERE id=?').run(Number(patch.pinned), r.id);
  }
  if (patch.reviewed && r.status === 'active')
    tx.conn.prepare('UPDATE memories SET reviewed_at=? WHERE id=?').run(d.clock.now(), r.id);
  tx.conn.prepare('UPDATE memories SET updated_at=? WHERE id=?').run(d.clock.now(), r.id);
  if (changed && r.status === 'pending' && r.approval_id) {
    // Bind the new owner to the replacement approval without erasing the run's taint.
    tx.conn.prepare("UPDATE memories SET source='user' WHERE id=? AND source='agent'").run(r.id);
    refreshProposal(d, tx, requireRow(tx.conn, r.id), r.approval_id);
  }
  const row = requireRow(tx.conn, r.id);
  return {
    value: view(row),
    changeSeq: updated(d, tx, row, by, changed && row.status === 'active'),
  };
}
export function createLibrary(d: MemoryDeps): Library {
  const { db } = d;
  return {
    list: (input) => list(db.conn, input, d.clock.now()),
    get({ id }) {
      const entry = detail(requireRow(db.conn, id), d.clock.now());
      return { ...entry, provenance: entry.provenance ?? {}, revisions: revisions(d, id) };
    },
    counts({ agentId }) {
      agent(db.conn, agentId);
      return counts(db.conn, agentId);
    },
    create(input, { principal }) {
      if ((input.scope === 'agent') !== !!input.agentId) throw new KodaError('memory.invalid');
      if (input.agentId) agent(db.conn, input.agentId);
      return db.write((tx) => {
        const result = insert(
          d,
          tx,
          {
            ...textOf(input),
            owner: input.agentId ?? null,
            pin: !!input.pinned,
            source: 'user',
            tainted: false,
            pending: false,
          },
          principal,
        );
        return { value: view(result.row), changeSeq: result.changeSeq };
      });
    },
    update({ id, patch }, { principal }) {
      return db.write((tx) => edit(d, tx, requireRow(tx.conn, id), principal, patch));
    },
    delete({ ids }, { principal }) {
      return db.write((tx) => ({
        value: { ok: true as const },
        changeSeq: erase(
          d,
          tx,
          [...new Set(ids)].map((id) => requireRow(tx.conn, id)),
          principal,
          'user',
        ),
      }));
    },
    clear({ agentId, confirmName }, caller) {
      local(caller);
      if (agent(db.conn, agentId).name !== confirmName)
        throw new KodaError('agent.confirm_mismatch');
      return db.write((tx) => clearAgent(d, tx, agentId, caller.principal));
    },
    restoreRevision({ id, rev }, { principal }) {
      return db.write((tx) => {
        const old = revisions(d, id).find((r) => r.rev === rev);
        if (!old) throw new KodaError('memory.not_found');
        return edit(d, tx, requireRow(tx.conn, id), principal, textOf(old));
      });
    },
    reviewImported({ ids, action, pin }, caller) {
      local(caller);
      const allow = action === 'accept';
      if (pin?.some((id) => !allow || !ids.includes(id))) throw new KodaError('memory.invalid');
      return db.write((tx) => {
        let changeSeq = d.feed.head();
        const keys = new Set(ids);
        for (const id of keys) {
          const row = requireRow(tx.conn, id);
          if (row.source !== 'import' || row.status !== 'pending')
            throw new KodaError('memory.not_found');
          changeSeq = settle(d, tx, row, allow, !!pin?.includes(id), caller.principal);
        }
        return {
          value: { accepted: allow ? keys.size : 0, rejected: allow ? 0 : keys.size },
          changeSeq,
        };
      });
    },
  };
}
