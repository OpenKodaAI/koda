import { afterEach, describe, expect, it } from 'vitest';
import { LOCAL, PROVIDER, agentsHarness, validForm, type AgentsHarness } from './testing';

let h: AgentsHarness;
afterEach(() => h.close());

const RUN = '01JF0000000000000000000AAB';
const starter = (id: 'lead' | 'builder' | 'reviewer' | 'ci', name: string) => ({
  id,
  name,
  role: 'Role',
});

describe('onboarding starter team (L10 §5.10)', () => {
  it('lists the six bundled starters in order', async () => {
    h = agentsHarness();
    expect((await h.service.starterTeam()).map((s) => s.id)).toEqual([
      'lead',
      'builder',
      'reviewer',
      'ci',
      'researcher',
      'analyst',
    ]);
  });

  it('L10 §4.1: deselecting a busy starter refuses the entire selection and never stops its work', async () => {
    h = agentsHarness();
    const lead = starter('lead', 'Nova');
    const team = await h.service.createTeam(
      {
        idempotencyKey: RUN,
        starters: [lead, starter('builder', 'Bob')],
      },
      LOCAL,
    );
    const builder = team.value[1];
    if (!builder) throw new Error('missing builder');
    h.activeRuns.set(builder.id, 1);
    await expect(
      h.service.createTeam(
        {
          idempotencyKey: RUN,
          starters: [lead, starter('reviewer', 'Rita')],
        },
        LOCAL,
      ),
    ).rejects.toMatchObject({ code: 'agent.busy' });
    const active = await h.service.list({ state: 'active', limit: 200 }, 'local-desktop');
    expect(active.items.map((a) => a.name).sort()).toEqual(['Bob', 'Nova']);
    expect(h.cancelled).toEqual([]);
  });

  it('L10 AC 21: with no provider, createTeam makes agents with modelStatus missing and one DM each; a repeat with a starter deselected archives it and creates nothing twice', async () => {
    h = agentsHarness();
    const input = {
      starters: [starter('lead', 'Nova'), starter('builder', 'Bob'), starter('reviewer', 'Rita')],
      idempotencyKey: RUN,
    };
    const first = await h.service.createTeam(input, LOCAL);
    expect(first.value.map((a) => a.name)).toEqual(['Nova', 'Bob', 'Rita']);
    for (const agent of first.value) {
      expect(agent).toMatchObject({ modelStatus: 'missing', providerId: null, modelId: null });
      expect(h.dms.has(agent.id)).toBe(true);
    }
    expect(h.dms.size).toBe(3);
    expect(h.settings.get('workspace.leadAgentId')).toBe(first.value[0]?.id);

    const again = await h.service.createTeam(
      { ...input, starters: [starter('lead', 'Nova'), starter('builder', 'Bob')] },
      LOCAL,
    );
    expect(again.value.map((a) => a.id)).toEqual(first.value.slice(0, 2).map((a) => a.id));
    const rita = first.value[2]?.id ?? '';
    expect((await h.service.get({ id: rita })).state).toBe('archived');
    expect(h.db.conn.prepare('select count(*) from agents').pluck().get()).toBe(3);
    expect(h.dms.size).toBe(3);

    // Selecting it again in the same run brings the same agent back.
    const third = await h.service.createTeam(input, LOCAL);
    expect(third.value.map((a) => a.id)).toEqual(first.value.map((a) => a.id));
    expect((await h.service.get({ id: rita })).state).toBe('active');
  });

  it('uses the chosen model, the agent language and the seeds; clashing names get " 2"', async () => {
    h = agentsHarness();
    h.settings.set('agentLocale', 'pt-BR', 'local-desktop');
    await h.service.create({ form: validForm({ name: 'Bob' }) }, LOCAL);
    const { value } = await h.service.createTeam(
      {
        starters: [starter('builder', 'Bob')],
        providerId: PROVIDER,
        modelId: 'model-a',
        idempotencyKey: RUN,
      },
      LOCAL,
    );
    expect(value[0]).toMatchObject({
      name: 'Bob 2',
      providerId: PROVIDER,
      modelId: 'model-a',
      modelStatus: 'unknown',
      permissions: { mode: 'ask', canSendMessages: false },
      tools: [],
      mascot: { seed: 'starter-builder' },
    });
    expect(value[0]?.instructions).toMatch(/^Você é um engenheiro/);
  });

  it('L10 AC 25: the lead starter becomes the lead when createTeam creates it', async () => {
    h = agentsHarness();
    const { value } = await h.service.createTeam(
      { starters: [starter('builder', 'Bob'), starter('lead', 'Nova')], idempotencyKey: RUN },
      LOCAL,
    );
    expect(h.settings.get('workspace.leadAgentId')).toBe(value[1]?.id);
  });
});
