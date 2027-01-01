import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { ConversationsFacade } from '../routes/conversations';
import { killJobsOnArchive } from './tools';
import type { Kernel } from './types';

/** L08 §5.6, AC 12 (adv-m3 tools #14): archiving a conversation kills its sessions' jobs. */

let t: MigratedTestDb | undefined;
afterEach(() => t?.close());

describe('jobs of an archived conversation (adv-m3 tools #14)', () => {
  it('L08 AC 12: archive and delete kill the background jobs of the sessions of that conversation only', async () => {
    t = migratedTestDb();
    const conn = t.db.conn;
    conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at)
         values ('agt_1', 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      )
      .run();
    for (const c of ['cnv_1', 'cnv_2']) {
      conn
        .prepare(
          `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
           values (?, 'dm', 'Ada', 'agt_1', 0, 0)`,
        )
        .run(c);
    }
    for (const [s, c] of [
      ['ses_1', 'cnv_1'],
      ['ses_3', 'cnv_2'],
    ]) {
      conn
        .prepare(
          `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
           values (?, ?, 'new', 'empty', 0)`,
        )
        .run(s, c);
    }
    const killed: string[] = [];
    const archived: string[] = [];
    const facade = {
      archive: (input: { id: string }) => {
        archived.push(input.id);
        return Promise.resolve({ value: {}, changeSeq: 1 });
      },
      remove: () => Promise.resolve({ value: { ok: true }, changeSeq: 2 }),
    } as unknown as ConversationsFacade;
    const wrapped = killJobsOnArchive(
      { db: t.db, logger: { warn: () => undefined } } as unknown as Kernel,
      facade,
      { killForSession: (id) => (killed.push(id), 1) },
    );
    await wrapped.archive({ id: 'cnv_1' } as never, 'local-desktop');
    expect(archived).toEqual(['cnv_1']);
    expect(killed).toEqual(['ses_1']);
    await wrapped.remove('cnv_2', 'local-desktop');
    expect(killed).toEqual(['ses_1', 'ses_3']);
  });

  it('a failed archive kills nothing', async () => {
    t = migratedTestDb();
    const killed: string[] = [];
    const facade = {
      archive: () => Promise.reject(new Error('conversation.busy')),
    } as unknown as ConversationsFacade;
    const wrapped = killJobsOnArchive(
      { db: t.db, logger: { warn: () => undefined } } as unknown as Kernel,
      facade,
      { killForSession: (id) => (killed.push(id), 1) },
    );
    await expect(wrapped.archive({ id: 'cnv_1' } as never, 'local-desktop')).rejects.toThrow();
    expect(killed).toEqual([]);
  });
});
