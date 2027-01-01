import { afterEach, describe, expect, it } from 'vitest';
import { LOCAL, agentsHarness, validForm, type AgentsHarness } from './testing';

let h: AgentsHarness;
afterEach(() => h.close());

describe('ports offered (L10 §3.5)', () => {
  it('AgentDirectory lists non-archived agents in team order and names the lead', async () => {
    h = agentsHarness();
    const a = (await h.service.create({ form: validForm({ name: 'Nova' }) }, LOCAL)).value;
    const b = (await h.service.create({ form: validForm({ name: 'Rune' }) }, LOCAL)).value;
    await h.service.archive({ id: b.id }, LOCAL);
    expect(h.agents.directory.activeIds()).toEqual([a.id]);
    expect(h.agents.directory.list().map((r) => r.name)).toEqual(['Nova']);
    expect(h.agents.directory.get(b.id)).toMatchObject({ state: 'archived' });
    expect(h.agents.directory.lead()).toBe(a.id);
  });

  it('firstCreated skips archived agents; unarchiving into an empty lead claims it', async () => {
    h = agentsHarness();
    const a = (await h.service.create({ form: validForm({ name: 'Nova' }) }, LOCAL)).value;
    const b = (await h.service.create({ form: validForm({ name: 'Rune' }) }, LOCAL)).value;
    await h.service.delete({ id: b.id, confirmName: 'Rune' }, LOCAL);
    await h.service.archive({ id: a.id }, LOCAL);
    expect(h.agents.directory.lead()).toBeNull();
    expect(h.agents.directory.firstCreated()).toBeNull();
    const c = (await h.service.create({ form: validForm({ name: 'Ada' }) }, LOCAL)).value;
    expect(h.agents.directory.firstCreated()).toBe(c.id);
    await h.service.delete({ id: c.id, confirmName: 'Ada' }, LOCAL);
    await h.service.unarchive({ id: a.id }, LOCAL);
    expect(h.agents.directory.lead()).toBe(a.id);
  });

  it('SearchSource.document gives name, description and the first 2 KB of instructions; null once deleted', async () => {
    h = agentsHarness();
    const long = `${'é'.repeat(1_500)} tail that is cut off`;
    const { value } = await h.service.create(
      { form: validForm({ description: 'Ships code.', instructions: long }) },
      LOCAL,
    );
    const doc = h.agents.search.document('agent', value.id);
    expect(doc).toMatchObject({ title: 'Rune', keywords: 'Engineer', hidden: false });
    expect(doc?.body.startsWith('Ships code.\né')).toBe(true);
    expect(Buffer.byteLength(doc?.body ?? '') - Buffer.byteLength('Ships code.\n')).toBe(2_048);
    expect(doc?.body).not.toContain('tail');
    await h.service.archive({ id: value.id }, LOCAL);
    expect(h.agents.search.document('agent', value.id)?.hidden).toBe(true);
    await h.service.delete({ id: value.id, confirmName: 'Rune' }, LOCAL);
    expect(h.agents.search.document('agent', value.id)).toBeNull();
  });

  it('loads the stored row accessFor of agents.update needs, and nothing for other procedures', async () => {
    h = agentsHarness();
    const { value } = await h.service.create({ form: validForm() }, LOCAL);
    await expect(
      h.agents.accessLoader.load('agents.update', { id: value.id, rev: 1, patch: {} }),
    ).resolves.toMatchObject({
      permissions: { mode: 'ask' },
      fallbackAllowCrossing: false,
      tools: [],
      modelChangeCrosses: false,
    });
    await expect(h.agents.accessLoader.load('agents.get', { id: value.id })).resolves.toBe(
      undefined,
    );
  });
});
