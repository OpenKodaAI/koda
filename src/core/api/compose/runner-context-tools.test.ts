import { expect, it, vi } from 'vitest';
import { migratedTestDb, seedSession } from '../../db/testing';
import type { Kernel } from './types';
import { assemblerPortsOf } from './runner-context';

it('L06 AC 25, L07 §5.13: a chained handoff keeps six visible messages at the two recorded cutoffs', async () => {
  const t = migratedTestDb();
  try {
    const { sessionId: root, conversationId } = seedSession(t.db, t.ids);
    const conn = t.db.conn;
    const put =
      conn.prepare(`insert into messages(id,conversation_id,session_id,ord,author_kind,status,branch,blocks,text,first_seq,last_seq,created_at,updated_at)
     values(?,?,?,?,'user',?,?,'[]',?,?,?,0,0)`);
    let ord = 0;
    const add = (
      session: string,
      seq: number,
      text: string,
      status = 'complete',
      branch = 'current',
      end = seq,
    ) => put.run(t.ids.next('msg'), conversationId, session, ++ord, status, branch, text, seq, end);
    const next = (previous: string, cut: number | null) => {
      conn
        .prepare(
          "update sessions set status='closed',closed_at=1 where conversation_id=? and status='active'",
        )
        .run(conversationId);
      const id = t.ids.next('ses');
      conn
        .prepare(
          `insert into sessions(id,conversation_id,opened_reason,seed,predecessor_session_id,parent_seq,created_at)
       values(?,?,'handoff','handoff',?,?,0)`,
        )
        .run(id, conversationId, previous, cut);
      return id;
    };
    for (let n = 1; n <= 7; n++) add(root, n, 'original-' + n);
    add(root, 8, 'later');
    const hop = next(root, 7);
    add(hop, 1, 'one');
    add(hop, 2, 'removed', 'deleted');
    add(hop, 3, 'old', 'superseded');
    add(hop, 4, 'changed', 'complete', 'current', 9);
    add(hop, 5, 'undo', 'complete', 'rewound');
    add(hop, 6, 'two');
    add(hop, 7, 'after');
    const child = next(hop, 6);
    add(child, 1, 'current');
    const ports = assemblerPortsOf(
      { db: t.db } as unknown as Kernel,
      {} as Parameters<typeof assemblerPortsOf>[1],
    );
    const messages = async (id: string) => (await ports.messages.history(id)).map((m) => m.text);
    expect(await messages(child)).toEqual([
      'original-4',
      'original-5',
      'original-6',
      'original-7',
      'one',
      'two',
      'current',
    ]);
    expect(await messages(next(child, null))).toEqual([]);
    const foreign = next(root, 7);
    conn
      .prepare(
        `insert into conversations(id,kind,title,created_at,updated_at) values ('elsewhere','dm','other',0,0)`,
      )
      .run();
    conn.prepare("update sessions set conversation_id='elsewhere' where id=?").run(foreign);
    expect(await messages(foreign)).toEqual([]);
    conn.prepare('update sessions set predecessor_session_id=? where id=?').run(child, hop);
    expect(await messages(child)).toEqual(['one', 'two', 'current']);
  } finally {
    t.close();
  }
});
it('L16 AC 6 passes the scoped schema through context assembly without a second settings lookup', () => {
  const t = migratedTestDb();
  try {
    const inputSchema = {
      type: 'object',
      properties: { koda_account: { type: 'string', enum: ['acc_a', 'acc_b'] } },
    };
    const view = {
      name: 'gmail__list',
      group: 'integration',
      origin: 'integration',
      originRef: 'gmail',
      description: 'List mail',
      inputSchema,
      effectiveClasses: ['read'],
      deferred: false,
    };
    const detail = vi.fn(() => ({ ...view, inputSchema: {} }));
    const registry = { contextFor: vi.fn(() => [view]), detail };
    const ports = assemblerPortsOf(
      { db: t.db } as unknown as Kernel,
      { tools: { registry } } as unknown as Parameters<typeof assemblerPortsOf>[1],
    );
    expect(ports.tools.definitionsFor('run_1', ['read'], 65536)).toEqual([view]);
    expect(registry.contextFor).toHaveBeenCalledWith('run_1', ['read'], 65536);
    expect(detail).not.toHaveBeenCalled();
  } finally {
    t.close();
  }
});
