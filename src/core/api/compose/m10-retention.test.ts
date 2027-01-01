import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { DAY } from './m10-autonomy-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What a host lets go of, once its desktop has it (L24b §5.23). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const FIRST_LOOK = 11 * 60_000;
type Pair = Awaited<ReturnType<typeof pair>>;

const there = (h: Pair, table: string, column = 'id') =>
  h.host.prepare(`select ${column} from ${table}`).pluck().all() as string[];
/** The time passes, and the host looks at what it keeps. */
async function later(h: Pair, ms: number) {
  await h.later(ms);
  h.p.host.clock.advance(FIRST_LOOK);
}

describe.skipIf(process.platform === 'win32')('retention on a host', { timeout: 60_000 }, () => {
  it('L24b §5.23: deletes a closed session a week after its desktop read it, and no open one', async () => {
    const h = await pair();
    await h.load([said('The first answer'), said('The second'), said('Still here')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'One');
    const old = h.mirror(conversationId).mirror_of!;
    await h.t.client.sessions.clear({ conversationId });
    await h.ask(conversationId, 'Two');
    const open = h.mirror(conversationId).mirror_of!;
    expect(open).not.toBe(old);
    await h
      .until(() =>
        h.host.prepare('select closed_at from link_sessions where session_id = ?').pluck().get(old),
      )
      .not.toBeNull();

    await later(h, 6 * DAY);
    expect(there(h, 'sessions')).toEqual(expect.arrayContaining([old, open]));
    // An acknowledgement that never came keeps the rows, however old they are.
    const ack = h.host.prepare('update link_sessions set acked_seq = ? where session_id = ?');
    ack.run(1, old);
    await later(h, 2 * DAY);
    expect(there(h, 'sessions')).toContain(old);

    ack.run(1_000_000, old);
    await later(h, DAY);
    expect(there(h, 'sessions')).not.toContain(old);
    expect(there(h, 'sessions')).toContain(open);
    expect(there(h, 'messages', 'text')).not.toContain('The first answer');
    // Its headers wait for their thirty days, and the newest one stays after that.
    expect(there(h, 'link_runs', 'run_id')).toHaveLength(2);
    await later(h, 40 * DAY);
    expect(there(h, 'link_runs', 'run_id')).toHaveLength(1);
    expect((await h.said(conversationId)).map(({ text }) => text)).toEqual(
      expect.arrayContaining(['The second']),
    );
    await h.ask(conversationId, 'Three');
    expect((await h.said(conversationId)).at(-1)?.text).toBe('Still here');
  });

  it('deletes a conversation that was deleted here with everything that was sent for it', async () => {
    const h = await pair();
    await h.load([said('Words')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'One');
    const session = h.mirror(conversationId).mirror_of!;
    // The host has it whole, and the desktop lets it go for good.
    h.host
      .prepare('update link_sessions set closed_at = 1, delete_it = 1 where session_id = ?')
      .run(session);
    h.host.prepare('insert into link_tombstones (run_id, at) values (?, ?)').run('run_old', 1);
    await later(h, DAY);
    for (const table of ['sessions', 'conversations', 'messages', 'runs'])
      expect(there(h, table)).toEqual([]);
    expect(there(h, 'link_tombstones', 'run_id')).toEqual([]);
  });
});
