import { expect, it, onTestFinished } from 'vitest';
import type { Id } from '@koda/contracts/ids';
import { migratedTestDb, projectFixture } from '../../db/testing';
import { KodaError } from '../../kernel';
import { createSessionsService } from '../runs/service';
import { engineHarness } from '../runs/testing';

/** L24b §5.5: the target of a session is fixed when it is made, and its runs inherit it. */

const HOST = 'hst_01J0000000000000000000000A' as const;
const OTHER = 'hst_01J0000000000000000000000B' as const;

function setup() {
  const t = migratedTestDb();
  const worktreeId = projectFixture(t) as Id<'wtr'>;
  const checkout = { hostId: null as string | null };
  const h = engineHarness({
    ...t,
    requireWorktree: () => checkout,
    requireHost(id: string) {
      if (id !== HOST) throw new KodaError('host.not_found');
    },
  } as Parameters<typeof engineHarness>[0]);
  onTestFinished(() => {
    h.core.scheduler.stop();
    t.close();
  });
  const { agentId } = h.addAgent('Ada');
  const create = (
    input: { hostId?: Id<'hst'>; worktreeId?: Id<'wtr'> },
    kind = 'session' as const,
  ) =>
    h.conversations.createFromRpc({ kind, agentIds: [agentId], ...input }, 'local-desktop').value;
  const work = (runId: string) =>
    t.db.conn
      .prepare(
        `select s.id as sessionId, s.host_id as session, r.host_id as run
           from runs r join sessions s on s.id = r.session_id where r.id = ?`,
      )
      .get(runId) as { sessionId: string; session: string | null; run: string | null };
  return { h, agentId, worktreeId, checkout, create, work };
}

it('gives the session and its runs the host that was asked for', () => {
  const { h, create, work } = setup();
  const made = create({ hostId: HOST });
  expect(made.hostId).toBe(HOST);
  expect(h.conversations.detail(made.id).conversation.hostId).toBe(HOST);
  const first = work(h.send(made.id, 'look around').runId);
  expect(first).toMatchObject({ session: HOST, run: HOST });

  // A later change of the row does not move a session that is open.
  h.db.write((tx) =>
    tx.conn.prepare('update conversations set host_id = null where id = ?').run(made.id),
  );
  expect(work(h.send(made.id, 'and again').runId)).toEqual(first);
});

it('L24b AC 16: with concurrency=1 a second run targeting the host is held task-limit', () => {
  const { h, create } = setup();
  h.setHostLimit(1);
  const send = (id: string) => h.send(id, 'work').runId;
  const first = send(create({ hostId: HOST }).id);
  const second = send(create({ hostId: HOST }).id);
  const held = { status: 'held', hold_reason: 'task-limit' };
  expect([h.status(first), h.run(second)]).toEqual(['running', expect.objectContaining(held)]);

  // Work on this computer and a run that waits take nothing from the host.
  const { conversationId } = h.addAgent('Bob');
  expect(h.status(send(conversationId))).toBe('running');
  h.core.transitions.apply(first, 'approval_requested', 'system');
  h.core.scheduler.pass();
  expect(h.status(second)).toBe('running');
  h.core.transitions.apply(first, 'answered', 'local-desktop');
  expect(h.run(first)).toMatchObject(held);
  h.core.transitions.apply(second, 'final', 'system');
  h.core.scheduler.pass();
  expect(h.status(first)).toBe('running');
});

it('takes the host of the checkout and refuses another one', () => {
  const { create, checkout, worktreeId } = setup();
  expect(create({ worktreeId })).not.toHaveProperty('hostId');
  checkout.hostId = HOST;
  expect(create({ worktreeId }).hostId).toBe(HOST);
  expect(create({ worktreeId, hostId: HOST }).hostId).toBe(HOST);
  expect(() => create({ worktreeId, hostId: OTHER })).toThrow(
    expect.objectContaining({ code: 'rpc.invalid_input' }),
  );
});

it('takes this computer for no host and refuses one that is not there', () => {
  const { h, agentId, create } = setup();
  expect(create({})).not.toHaveProperty('hostId');
  expect(create({ hostId: 'hst_local' })).not.toHaveProperty('hostId');
  expect(() => create({ hostId: OTHER })).toThrow(
    expect.objectContaining({ code: 'host.not_found' }),
  );
  expect(() => h.conversations.create({ kind: 'dm', agentIds: [agentId], hostId: HOST })).toThrow(
    expect.objectContaining({ code: 'rpc.invalid_input' }),
  );
});

it('keeps the host in a fork', async () => {
  const { h, create, work } = setup();
  const made = create({ hostId: HOST });
  const { messageId } = h.send(made.id, 'look around');
  const service = createSessionsService(h.core, (id) => h.conversations.get(id));
  const fork = (await service.fork({ fromMessageId: messageId }, 'local-desktop')).value;
  expect(fork.hostId).toBe(HOST);
  expect(work(h.send(fork.id, 'another way').runId)).toMatchObject({ session: HOST, run: HOST });
});
