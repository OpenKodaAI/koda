import { describe, expect, it } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { createMockCore } from '.';

const RUN = '01JM0CK0000000000000000051';
const empty = () => createMockCore({ params: new URLSearchParams('live=off&seed=empty') });

async function code(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!(error instanceof KodaError)) throw new Error('expected a KodaError');
  return error.code;
}

async function team(mock: ReturnType<typeof empty>, ids: string[], key = RUN) {
  const starters = await mock.client.onboarding.starterTeam({});
  const chosen = ids.map((id) => {
    const starter = starters.find((row) => row.id === id);
    if (!starter) throw new Error(id);
    return { id: starter.id, name: starter.name, role: starter.role };
  });
  return mock.client.onboarding.createTeam({ starters: chosen, idempotencyKey: key });
}

describe('mock onboarding team (L10 §5.10, §5.11)', () => {
  it('lists the six starters', async () => {
    const starters = await empty().client.onboarding.starterTeam({});
    expect(starters.map((row) => row.id)).toEqual([
      'lead',
      'builder',
      'reviewer',
      'ci',
      'researcher',
      'analyst',
    ]);
  });

  it('creates the team in starter order with a DM each, and the lead starter as lead', async () => {
    const mock = empty();
    const { value } = await team(mock, ['builder', 'lead']);
    expect(value.map((agent) => agent.name)).toEqual(['Builder', 'Team lead']);
    expect(value.every((agent) => agent.modelStatus === 'missing')).toBe(true);
    const all = await mock.client.settings.all({});
    expect(all.workspace['workspace.leadAgentId']).toBe(value[1]?.id);
    const dms = (await mock.client.conversations.list({})).items.filter((row) => row.kind === 'dm');
    expect(dms.map((row) => row.agentIds[0]).sort()).toEqual(value.map((a) => a.id).sort());
  });

  it('a repeat in the same run archives deselected starters and adds new ones', async () => {
    const mock = empty();
    const first = await team(mock, ['lead', 'builder']);
    const second = await team(mock, ['lead', 'reviewer']);
    expect(second.value[0]?.id).toBe(first.value[0]?.id);
    const builder = await mock.client.agents.get({ id: first.value[1]?.id ?? '' });
    expect(builder.state).toBe('archived');
    expect(second.value.map((agent) => agent.name)).toEqual(['Team lead', 'Reviewer']);
  });

  it('a name clash gets " 2"', async () => {
    const mock = empty();
    await team(mock, ['builder']);
    const other = await team(mock, ['builder'], '01JM0CK0000000000000000052');
    expect(other.value[0]?.name).toBe('Builder 2');
  });

  it('archiving the lead is refused while another agent is live; the last one clears it', async () => {
    const mock = empty();
    const { value } = await team(mock, ['lead', 'builder']);
    const [lead, builder] = value;
    if (!lead || !builder) throw new Error('team');
    expect(await code(mock.client.agents.archive({ id: lead.id }))).toBe('agent.is_lead');
    await mock.client.agents.archive({ id: builder.id });
    expect((await mock.client.agents.archive({ id: lead.id })).value.state).toBe('archived');
    expect((await mock.client.settings.all({})).workspace['workspace.leadAgentId']).toBeNull();
  });

  it('agents.reorder takes exactly the non-archived agents (L10 §3.2)', async () => {
    const mock = empty();
    const { value } = await team(mock, ['lead', 'builder', 'reviewer']);
    const ids = value.map((agent) => agent.id);
    expect(await code(mock.client.agents.reorder({ ids: ids.slice(1) }))).toBe('agent.invalid');
    await mock.client.agents.reorder({ ids: [...ids].reverse() });
    const listed = (await mock.client.agents.list({})).items.map((agent) => agent.id);
    expect(listed).toEqual([...ids].reverse());
  });
});
