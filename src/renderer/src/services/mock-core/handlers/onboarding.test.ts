import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockCore, mockUlid } from '..';

const RUN = mockUlid(77);
const core = (search = 'live=off&seed=empty') =>
  createMockCore({ params: new URLSearchParams(search) });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const pick = (id: 'lead' | 'builder' | 'reviewer', name: string) => ({ id, name, role: 'Role' });

describe('mock onboarding.* (L10 §5.10, L26 §5.9)', () => {
  it('serves six starters and creates the picks with a DM each, the lead first', async () => {
    const mock = core();
    expect(await mock.client.onboarding.starterTeam({})).toHaveLength(6);
    const out = await mock.client.onboarding.createTeam({
      starters: [pick('lead', 'Líder'), pick('builder', 'Construtor')],
      idempotencyKey: RUN,
    });
    expect(out.value.map((agent) => agent.name)).toEqual(['Líder', 'Construtor']);
    const done = await mock.client.onboarding.complete({ skipped: false, idempotencyKey: RUN });
    const landing = done.value.landing;
    expect(landing.kind).toBe('conversation');
    if (landing.kind !== 'conversation') return;
    const dm = await mock.client.conversations.get({ id: landing.id });
    expect(dm.conversation.agentIds).toEqual([out.value[0]?.id]);
  });

  it('a repeat in the same run keeps picks and archives the deselected', async () => {
    const mock = core();
    const first = await mock.client.onboarding.createTeam({
      starters: [pick('lead', 'Lead'), pick('reviewer', 'Reviewer')],
      idempotencyKey: RUN,
    });
    const second = await mock.client.onboarding.createTeam({
      starters: [pick('lead', 'Lead')],
      idempotencyKey: RUN,
    });
    expect(second.value[0]?.id).toBe(first.value[0]?.id);
    const reviewer = mock.state.agents.find((agent) => agent.id === first.value[1]?.id);
    expect(reviewer?.state).toBe('archived');
    expect(mock.state.agents).toHaveLength(2);
  });

  it('vault.setup moves an unavailable vault to unlocked only with a passphrase', async () => {
    const mock = core('live=off&vault=unavailable');
    expect((await mock.client.vault.status({})).state).toBe('unavailable');
    await expect(mock.client.vault.setup({ method: 'safe-storage' })).rejects.toMatchObject({
      code: 'vault.unavailable',
    });
    await mock.client.vault.setup({ method: 'passphrase', passphrase: 'correct horse battery' });
    expect((await mock.client.vault.status({})).state).toBe('unlocked');
  });
});
