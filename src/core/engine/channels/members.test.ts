import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { ensureActive } from '../sessions/sessions';
import { joinConversation } from './join';
import { channelHarness, type ChannelHarness } from './testing';

let h: ChannelHarness;
beforeEach(() => {
  h = channelHarness(migratedTestDb());
});
afterEach(() => h.close());

const members = (id: string) =>
  h.core.channels.members.list(id).map((m) => `${m.agentId}:${m.role}`);
const agents = (n: number) =>
  Array.from({ length: n }, (_, i) => h.addAgent(`Agent ${String(i)}`).agentId);
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'none';
};

describe('channels.create', () => {
  it('one member works, a thirteenth and a lead outside the members are refused', () => {
    const ids = agents(13);
    const [a = '', b = ''] = ids;
    const alone = h.team(a);
    expect(members(alone)).toEqual([`${a}:lead`]);
    expect(members(h.team(...ids.slice(0, 12)))).toHaveLength(12);
    const before = h.db.conn.prepare('select count(*) from conversations').pluck().get();
    const create = (agentIds: string[], leadAgentId: string) => () =>
      h.core.channels.members.create({ title: 'T', agentIds, leadAgentId }, 'local-desktop');
    expect(code(create(ids, a))).toBe('channel.too_many_members');
    expect(code(create([b], a))).toBe('channel.lead_not_member');
    expect(h.db.conn.prepare('select count(*) from conversations').pluck().get()).toBe(before);
  });

  it('an archived or unknown agent leaves no channel behind', () => {
    const [a = '', b = ''] = agents(2);
    h.agents.set(b, { ...h.agents.get(b)!, state: 'archived' });
    const before = h.db.conn.prepare('select count(*) from conversations').pluck().get();
    expect(code(() => h.team(a, b))).toBe('agent.archived');
    expect(code(() => h.team(a, 'agt_none'))).toBe('agent.not_found');
    expect(h.db.conn.prepare('select count(*) from conversations').pluck().get()).toBe(before);
  });
});

describe('members', () => {
  it('L19 AC 16: the lead cannot be removed until another member leads', () => {
    const [a = '', b = ''] = agents(2);
    const id = h.team(a, b);
    const api = h.core.channels.members;
    const as = (agentId: string) => ({ conversationId: id, agentId });
    expect(code(() => api.remove(as(a), 'local-desktop'))).toBe('channel.cannot_remove_lead');
    const moved = api.setLead(as(b), 'local-desktop').value;
    expect(moved.leadAgentId).toBe(b);
    expect(members(id)).toEqual([`${a}:member`, `${b}:lead`]);
    expect(api.remove(as(a), 'local-desktop').value.agentIds).toEqual([b]);
    expect(h.eventNames('channel.').slice(-2)).toEqual([
      'channel.lead_changed',
      'channel.member_removed',
    ]);
  });

  it('adding twice writes one row and one notice; a thirteenth agent is refused', () => {
    const ids = agents(13);
    const id = h.team(...ids.slice(0, 11));
    const api = h.core.channels.members;
    for (let i = 0; i < 2; i += 1)
      api.add({ conversationId: id, agentId: ids[11] ?? '' }, 'local-desktop');
    expect(members(id)).toHaveLength(12);
    expect(h.messages(id).map((m) => m.notice)).toEqual([
      { kind: 'agent-joined', agentId: ids[11] },
    ]);
    expect(
      code(() => api.add({ conversationId: id, agentId: ids[12] ?? '' }, 'local-desktop')),
    ).toBe('channel.too_many_members');
  });

  it('a direct conversation gets the row of its own agent with its second member', () => {
    const ada = h.addAgent('Ada');
    const bob = h.addAgent('Bob');
    const input = { conversationId: ada.conversationId, agentId: bob.agentId };
    expect(members(ada.conversationId)).toEqual([`${ada.agentId}:lead`]);
    h.core.channels.members.add(input, 'local-desktop');
    expect(members(ada.conversationId)).toEqual([`${ada.agentId}:lead`, `${bob.agentId}:member`]);
    expect(code(() => h.core.channels.members.setLead(input, 'local-desktop'))).toBe(
      'conversation.kind_unsupported',
    );
  });

  it('joinConversation joins the transaction of its caller', () => {
    const [a = '', b = ''] = agents(2);
    const id = h.team(a);
    const join = (fail: boolean) => () =>
      h.db.write((tx) => {
        const session = ensureActive(h.ctx, tx, id, 'system');
        const joined = joinConversation(h.ctx, tx, {
          conversationId: id,
          sessionId: session.id,
          agentId: b,
          via: 'destination',
          principal: 'system',
        });
        if (fail) throw new Error('rolled back');
        return joined;
      });
    expect(join(true)).toThrow('rolled back');
    expect(members(id)).toEqual([`${a}:lead`]);
    expect(join(false)()).toBe(true);
    expect(join(false)()).toBe(false);
    expect(members(id)).toHaveLength(2);
  });

  it('after a lead was deleted the first member leads; an empty channel is archived', () => {
    const [a = '', b = ''] = agents(2);
    const kept = h.team(a, b);
    const empty = h.team(a);
    h.db.write((tx) => {
      tx.conn.prepare('delete from conversation_members where agent_id = ?').run(a);
      tx.conn
        .prepare('update conversations set lead_agent_id = null where lead_agent_id = ?')
        .run(a);
      h.core.channels.members.repair(tx);
      h.core.channels.members.repair(tx);
    });
    expect(members(kept)).toEqual([`${b}:lead`]);
    expect(
      h.db.conn.prepare('select status from conversations where id = ?').pluck().get(empty),
    ).toBe('archived');
    expect(h.eventNames('conversation.archived')).toHaveLength(1);
  });
});
