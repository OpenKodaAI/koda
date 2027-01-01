import { afterEach, describe, expect, it } from 'vitest';
import { agentUpdateAccess, type AgentAccessRow } from '@koda/contracts/rpc/agents';
import { modelRefsOverDb } from './model-refs';
import type { ModelCatalog, ModelChoice } from './ports';
import { DEVICE, LOCAL, PROVIDER, agentsHarness, validForm, type AgentsHarness } from './testing';

/**
 * The agents side of L04 model-policy (M2 breakdown §3 C): the crossing of `agents.update`'s
 * `accessFor`, `modelStatus` and the default chat model of `onboarding.createTeam`, against a fake
 * catalogue that answers like model-policy's (its own tests cover the rule itself), and the
 * `AgentModelRefs` port offered back.
 */

let h: AgentsHarness;
afterEach(() => h.close());

const OTHER = 'prv_01JF0000000000000000000001';
const CLI = 'crd_01JF0000000000000000000000';
const KEY = 'crd_01JF0000000000000000000001';

/** Another connection, or a cli credential to an api-key one, is a crossing (L04 §5.9). */
function crossingCatalog(calls: [ModelChoice, ModelChoice][] = []): ModelCatalog {
  const source = (c: ModelChoice) => (c.credentialId === KEY ? 'api' : 'subscription');
  return {
    status: () => 'ok',
    isModelAvailable: () => true,
    defaultChat: () => null,
    crosses(from, to) {
      calls.push([from, to]);
      if (from.providerId === null || to.providerId === null) return false;
      if (from.providerId !== to.providerId) return true;
      return source(from) === 'subscription' && source(to) === 'api';
    },
  };
}

let agentId = '';

async function newAgent(form = validForm()) {
  agentId = (await h.service.create({ form }, LOCAL)).value.id;
}

async function row(patch: Record<string, unknown>): Promise<AgentAccessRow> {
  const loaded = await h.agents.accessLoader.load('agents.update', { id: agentId, rev: 1, patch });
  if (!loaded) throw new Error('expected a row');
  return loaded as AgentAccessRow;
}

describe('agents.update crossing (L10 §3.2, L04 §5.9)', () => {
  it('L10 AC 31 / L04 AC 41: a cli → api-key credential or another connection needs approval; a model of the same connection and source applies at once', async () => {
    const calls: [ModelChoice, ModelChoice][] = [];
    h = agentsHarness({ catalog: crossingCatalog(calls) });
    await newAgent(validForm({ providerId: PROVIDER, modelId: 'm-a' }));
    const tag = async (patch: Record<string, unknown>) =>
      agentUpdateAccess({ patch }, await row(patch));
    expect(await tag({ credentialId: KEY })).toBe('remote-with-approval');
    expect(await tag({ providerId: OTHER, modelId: 'm-x' })).toBe('remote-with-approval');
    expect(await tag({ modelId: 'm-b' })).toBe('remote-allowed');
    expect(await tag({ credentialId: CLI })).toBe('remote-allowed');
    // The catalogue sees the stored choice and the patched one.
    expect(calls[0]).toEqual([
      { providerId: PROVIDER, modelId: 'm-a', credentialId: null },
      { providerId: PROVIDER, modelId: 'm-a', credentialId: KEY },
    ]);
    // A patch repeating the stored values is no change and asks nothing.
    const before = calls.length;
    expect((await row({ modelId: 'm-a' })).modelChangeCrosses).toBe(false);
    expect(calls).toHaveLength(before);
  });

  it('L04 §7: a device cannot re-point a crossing-consented fallback to another connection; within the connection it can', async () => {
    h = agentsHarness({ catalog: crossingCatalog() });
    await newAgent(validForm({ providerId: PROVIDER, modelId: 'm-a' }));
    const consented = await h.service.update(
      {
        id: agentId as `agt_${string}`,
        rev: 1,
        patch: { fallbackModelId: `${PROVIDER}:m-b`, fallbackAllowCrossing: true },
      },
      LOCAL,
    );
    const rev = consented.value.rev;
    // The hostile patch: the consent given for a fallback on PROVIDER now points at OTHER.
    const hostile = { fallbackModelId: `${OTHER}:m-x` };
    expect((await row(hostile)).fallbackChangeCrosses).toBe(true);
    expect(agentUpdateAccess({ patch: hostile }, await row(hostile))).toBe('local-only');
    await expect(
      h.service.update({ id: agentId as `agt_${string}`, rev, patch: hostile }, DEVICE),
    ).rejects.toMatchObject({ code: 'rpc.forbidden' });
    const refs = modelRefsOverDb({ db: h.db, feed: h.feed, clock: h.clock });
    expect(refs.get(agentId)?.fallbackModelId).toBe(`${PROVIDER}:m-b`);
    // Within the same connection and source the consent still covers it.
    const same = { fallbackModelId: `${PROVIDER}:m-c` };
    expect(agentUpdateAccess({ patch: same }, await row(same))).toBe('remote-allowed');
    // Dropping the consent in the same patch widens nothing.
    const dropped = { fallbackModelId: `${OTHER}:m-x`, fallbackAllowCrossing: false };
    expect(agentUpdateAccess({ patch: dropped }, await row(dropped))).toBe('remote-allowed');
  });

  it('fails closed without a crossing rule (M1 catalogue) or with a field it cannot read', async () => {
    h = agentsHarness();
    await newAgent();
    expect((await row({ modelId: 'model-b' })).modelChangeCrosses).toBe(true);
    h.close();
    h = agentsHarness({ catalog: crossingCatalog() });
    await newAgent();
    expect((await row({ modelId: 42 })).modelChangeCrosses).toBe(true);
  });
});

describe('the default chat model of the starter team (L10 §5.10)', () => {
  it('L10 AC 21 (second half): with a connected provider, createTeam gives agents ModelDefaults.chat and modelStatus ok', async () => {
    const chat = { providerId: PROVIDER, modelId: `${PROVIDER}:gpt-5` };
    h = agentsHarness({
      catalog: {
        status: (providerId, modelId) =>
          providerId === chat.providerId && modelId === chat.modelId ? 'ok' : 'missing',
        isModelAvailable: () => true,
        defaultChat: () => chat,
        crosses: () => false,
      },
    });
    const team = await h.service.createTeam(
      {
        starters: [
          { id: 'lead', name: 'Nova', role: 'Lead' },
          { id: 'builder', name: 'Bob', role: 'Builder' },
        ],
        idempotencyKey: '01JF0000000000000000000AAC',
      },
      LOCAL,
    );
    for (const agent of team.value) {
      expect(agent).toMatchObject({ ...chat, modelStatus: 'ok' });
    }
  });
});

describe('AgentModelRefs (offered to L04 model-policy)', () => {
  it('reads model, credential and fallback of live agents; lists who names a model in team order', async () => {
    h = agentsHarness();
    const a = (await h.service.create({ form: validForm({ name: 'Ana', modelId: 'm-1' }) }, LOCAL))
      .value;
    const b = (await h.service.create({ form: validForm({ name: 'Bo', modelId: 'm-2' }) }, LOCAL))
      .value;
    await h.service.update(
      { id: b.id, rev: b.rev, patch: { fallbackModelId: 'm-1', fallbackAllowCrossing: true } },
      LOCAL,
    );
    const refs = modelRefsOverDb({ db: h.db, feed: h.feed, clock: h.clock });
    expect(refs.get(b.id)).toEqual({
      id: b.id,
      name: 'Bo',
      providerId: PROVIDER,
      modelId: 'm-2',
      credentialId: null,
      fallbackModelId: 'm-1',
      fallbackAllowCrossing: true,
    });
    expect(refs.referencing('m-1').map((r) => r.id)).toEqual([a.id, b.id]);
    expect(refs.get('agt_01JF00000000000000000000ZZ')).toBeUndefined();
  });
});
