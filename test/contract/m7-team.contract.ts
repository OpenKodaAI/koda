import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/** `channels.*`, `workers.*`, `notifications.*` and the two searches of M7 on both legs (L19, L25). */

const UNKNOWN = {
  agent: 'agt_01JM0CK00000000000000000ZZ',
  chat: 'cnv_01JM0CK00000000000000000ZZ',
  run: 'run_01JM0CK00000000000000000ZZ',
} as const;

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`the team on the ${leg.name} Core (L19 §3)`, () => {
    let backend: ContractBackend | undefined;
    let lead: string;
    let member: string;
    let work: Awaited<ReturnType<typeof localWork>>;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const channel = async (title: string) =>
      (
        await client().channels.create({
          title,
          agentIds: [lead, member],
          leadAgentId: lead,
        })
      ).value;

    beforeAll(async () => {
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
      work = await localWork(client(), 'Lead bot');
      lead = work.agent.id;
      member = (await localWork(client(), 'Member bot')).agent.id;
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L19 §3.2: a channel is made with its members, and only in this way', async () => {
      const row = await channel('launch-week');
      expect(row).toMatchObject({
        kind: 'channel',
        title: 'launch-week',
        titleSource: 'user',
        leadAgentId: lead,
        agentIds: [lead, member],
      });
      expect(await client().channels.members({ conversationId: row.id })).toEqual([
        { agentId: lead, role: 'lead', busy: false },
        { agentId: member, role: 'member', busy: false },
      ]);
      const refused = (agentIds: string[], leadAgentId: string) =>
        client().channels.create({ title: 'bad', agentIds, leadAgentId });
      await expect(refused([member], lead)).rejects.toMatchObject({
        code: 'channel.lead_not_member',
      });
      await expect(refused([lead, UNKNOWN.agent], lead)).rejects.toMatchObject({
        code: 'agent.not_found',
      });
      await expect(
        client().channels.members({ conversationId: UNKNOWN.chat }),
      ).rejects.toMatchObject({ code: 'conversation.not_found' });
    });

    it('L19 §5.5: the lead can change but not leave, and a member can do both', async () => {
      const { channels, messages } = client();
      const { id: conversationId } = await channel('members');
      await expect(channels.removeMember({ conversationId, agentId: lead })).rejects.toMatchObject({
        code: 'channel.cannot_remove_lead',
      });
      const led = await channels.setLead({ conversationId, agentId: member });
      expect(led.value.leadAgentId).toBe(member);
      const left = await channels.removeMember({ conversationId, agentId: lead });
      expect(left.value.agentIds).toEqual([member]);
      await expect(channels.setLead({ conversationId, agentId: lead })).rejects.toMatchObject({
        code: 'channel.not_member',
      });
      const back = await channels.addMember({ conversationId, agentId: lead });
      expect(back.value.agentIds).toEqual([member, lead]);
      const notices = (await messages.list({ conversationId })).items.map((row) => row.notice);
      expect(notices).toContainEqual({ kind: 'agent-joined', agentId: lead });
    });

    it('L19 §5.7: no worker, no control', async () => {
      const { workers } = client();
      const { id: conversationId } = await channel('quiet');
      expect(await workers.list({ conversationId })).toEqual({ items: [], nextCursor: null });
      const missing = { code: 'rpc.not_found' };
      await expect(workers.stop({ workerId: UNKNOWN.run })).rejects.toMatchObject(missing);
      await expect(workers.continue({ workerId: UNKNOWN.run })).rejects.toMatchObject(missing);
      await expect(workers.cancel({ workerId: UNKNOWN.run })).rejects.toMatchObject(missing);
    });

    it('L25 §3.1: a message is found inside its conversation, with the place of the match', async () => {
      const { runId } = await work.call('Where is the zebra crossing?');
      const { conversationId } = await client().runs.get({ id: runId });
      const { items } = await client().search.inConversation({ conversationId, q: 'zeb' });
      expect(items).toHaveLength(1);
      expect(items[0]?.snippet).toContain('zebra');
      const [start, end] = items[0]?.ranges[0] ?? [0, 0];
      expect(items[0]?.snippet.slice(start, end)).toBe('zeb');
      await expect(
        client().search.inConversation({ conversationId: UNKNOWN.chat, q: 'zeb' }),
      ).rejects.toMatchObject({ code: 'conversation.not_found' });
    });

    it('L25 §3.1: an automation is found by its name, and home lists at most four rows', async () => {
      const { value } = await client().automations.create({
        name: 'Quokka digest',
        agentId: lead,
        prompt: 'Write it',
        trigger: { kind: 'schedule', cron: '0 7 * * *', tz: 'UTC' },
      });
      await expect
        .poll(async () => (await client().search.query({ q: 'quokka' })).groups, {
          timeout: 10_000,
        })
        .toMatchObject([
          {
            id: 'automations',
            items: [{ kind: 'automation', entityId: value.id, href: `/automations/${value.id}` }],
          },
        ]);
      expect((await client().search.home({})).needsYou.length).toBeLessThanOrEqual(4);
    });

    it('L25 §3.2: without a desktop the preview says so, and a window keeps its owner', async () => {
      await expect(client().notifications.test({ kind: 'needsYou' })).rejects.toMatchObject({
        code: 'core.no_host',
      });
      expect(await client().notifications.status({})).toEqual({ blocked: false });
      const seen = await client().notifications.setPresence({
        windowId: 'contract-window',
        focused: false,
        visibleRoute: null,
        lastInputAt: '2026-01-01T00:00:00.000Z',
      });
      expect(seen.value).toEqual({ ok: true });
    });
  });
}
