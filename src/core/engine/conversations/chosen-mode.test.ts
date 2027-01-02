import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { fakeAgentDirectory } from '../testing';
import { chosenMode } from './chosen-mode';

let t: MigratedTestDb;
let ada: string;
let bo: string;

beforeEach(() => {
  t = migratedTestDb();
  const directory = fakeAgentDirectory(t.db, t.ids);
  ada = directory.add('Ada');
  bo = directory.add('Bo');
});
afterEach(() => t.close());

function chat(lead: string, mode: string | null, parent?: string, origin = 'worker') {
  const id = t.ids.next('cnv');
  t.db.conn
    .prepare(
      `insert into conversations (id, kind, title, title_source, lead_agent_id, origin,
         permission_mode, parent_conversation_id, created_at, updated_at)
       values (?, 'dm', 'T', 'user', ?, ?, ?, ?, 0, 0)`,
    )
    .run(id, lead, parent ? origin : 'user', mode, parent ?? null);
  return id;
}

describe('the mode chosen for a chat (L09 §5.1, ADR 0208)', () => {
  it('is that of the chat, and null while nobody chose one', () => {
    const own = chat(ada, 'full-access');
    expect(chosenMode(t.db.conn, own, ada)).toEqual({ mode: 'full-access', conversationId: own });
    expect(chosenMode(t.db.conn, chat(ada, null), ada)).toBeNull();
    expect(chosenMode(t.db.conn, 'cnv_none', ada)).toBeNull();
  });

  it('holds in the hidden conversation of a worker of the same agent, and not of another', () => {
    const own = chat(ada, 'full-access');
    const worker = chat(ada, null, own);
    const deeper = chat(ada, null, worker);
    for (const id of [worker, deeper])
      expect(chosenMode(t.db.conn, id, ada)).toEqual({ mode: 'full-access', conversationId: own });
    expect(chosenMode(t.db.conn, chat(bo, null, own), bo)).toBeNull();
    // A copy of a chat is a chat of its own.
    expect(chosenMode(t.db.conn, chat(ada, null, own, 'fork'), ada)).toBeNull();
  });
});
