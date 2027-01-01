import { afterEach, describe, expect, it } from 'vitest';
import { setDefaultAccess } from '@koda/contracts/rpc/providers';
import { agentUpdateAccess } from '@koda/contracts/rpc/agents';
import type { AgentPermissions } from '@koda/contracts/entities/agent';
import { ANTHROPIC, OLLAMA, OPENAI, policyHarness, type PolicyHarness } from './testing';

let h: PolicyHarness;
afterEach(() => h.close());

const LOCAL = 'local-desktop' as const;
const AGENT = 'agt_01JF0000000000000000000001';

describe('isCrossingHop (L04 §5.9)', () => {
  it('another connection crosses; a subscription or local source to a billed credential crosses; the same billing does not', () => {
    h = policyHarness();
    h.dir.addConnection(ANTHROPIC, { source: 'subscription' });
    h.dir.addCredential('crd_01JF0000000000000000000001', ANTHROPIC, 'subscription', true);
    h.dir.addCredential('crd_01JF0000000000000000000002', ANTHROPIC, 'api');
    h.dir.addCredential('crd_01JF0000000000000000000003', ANTHROPIC, 'subscription');
    h.dir.addConnection(OPENAI);
    const opus = h.dir.addModel(ANTHROPIC, 'opus');
    const sonnet = h.dir.addModel(ANTHROPIC, 'sonnet');
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const { isCrossingHop } = h.module.policy;
    expect(isCrossingHop({ modelId: opus }, { modelId: gpt })).toBe(true);
    expect(isCrossingHop({ modelId: opus }, { modelId: sonnet })).toBe(false);
    expect(
      isCrossingHop(
        { modelId: opus },
        { modelId: sonnet, credentialId: 'crd_01JF0000000000000000000002' },
      ),
    ).toBe(true);
    expect(
      isCrossingHop(
        { modelId: opus },
        { modelId: sonnet, credentialId: 'crd_01JF0000000000000000000003' },
      ),
    ).toBe(false);
    // From billed to a subscription is not a new bill.
    expect(
      isCrossingHop(
        { modelId: opus, credentialId: 'crd_01JF0000000000000000000002' },
        { modelId: sonnet },
      ),
    ).toBe(false);
    // What it cannot classify fails closed.
    expect(isCrossingHop({ modelId: 'not-a-model-id' }, { modelId: sonnet })).toBe(true);
    expect(
      isCrossingHop(
        { modelId: opus },
        { modelId: sonnet, credentialId: 'crd_01JF00000000000000000000ZZ' },
      ),
    ).toBe(true);
  });
});

describe('isReachable (L04 §3, §5.9 "Reachable models")', () => {
  it('L04 AC 34 / AC 44: from a local Ollama model a same-connection model is reachable, a cloud model is not, and the agent fallback only with allowCrossing', () => {
    h = policyHarness();
    h.dir.addConnection(OLLAMA, { source: 'local' });
    const llama = h.dir.addModel(OLLAMA, 'llama3', { tier: 'local' });
    const qwen = h.dir.addModel(OLLAMA, 'qwen3', { tier: 'local' });
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const { isReachable } = h.module.policy;
    h.agents.add({ id: AGENT, providerId: OLLAMA, modelId: llama });
    expect(isReachable(llama, gpt, AGENT)).toBe(false);
    expect(isReachable(llama, qwen, AGENT)).toBe(true);

    h.agents.add({ id: AGENT, providerId: OLLAMA, modelId: llama, fallbackModelId: gpt });
    expect(isReachable(llama, gpt, AGENT)).toBe(false);
    h.agents.add({
      id: AGENT,
      providerId: OLLAMA,
      modelId: llama,
      fallbackModelId: gpt,
      fallbackAllowCrossing: true,
    });
    expect(isReachable(llama, gpt, AGENT)).toBe(true);
    expect(isReachable(llama, qwen, AGENT)).toBe(true);
  });

  it('the workspace fallback with consent counts only for an agent without its own fallback', () => {
    h = policyHarness();
    h.dir.addConnection(OLLAMA, { source: 'local' });
    const llama = h.dir.addModel(OLLAMA, 'llama3', { tier: 'local' });
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const mini = h.dir.addModel(OPENAI, 'gpt-5-mini');
    h.module.service.setFallback({ modelId: gpt, enabled: true, allowCrossing: true }, LOCAL);
    h.agents.add({ id: AGENT, providerId: OLLAMA, modelId: llama });
    expect(h.module.policy.isReachable(llama, gpt, AGENT)).toBe(true);
    expect(h.module.policy.isReachable(llama, gpt, null)).toBe(true);
    expect(h.module.policy.isReachable(llama, mini, AGENT)).toBe(false);
    h.module.service.setFallback({ modelId: gpt, enabled: false }, LOCAL);
    expect(h.module.policy.isReachable(llama, gpt, AGENT)).toBe(false);
  });
});

describe('the crossing classification of the access rules (L04 §3, §7; L10 §3.2)', () => {
  const permissions: AgentPermissions = {
    mode: 'ask',
    canSendMessages: false,
    canSpendMoney: false,
    canDeleteFiles: false,
    canPublish: false,
    audience: 'only-me',
    browserProfile: 'own',
    externalMemory: 'off',
    externalKnowledge: false,
    externalRuntimeAcks: [],
  };

  it('L04 AC 41 / L10 AC 31: an agent moving from a cli to an api-key credential, or to another connection, needs approval; a change within the same connection and source applies at once', () => {
    h = policyHarness();
    h.dir.addConnection(ANTHROPIC, { source: 'subscription' });
    h.dir.addCredential('crd_01JF0000000000000000000001', ANTHROPIC, 'subscription', true);
    h.dir.addCredential('crd_01JF0000000000000000000002', ANTHROPIC, 'api');
    h.dir.addConnection(OPENAI);
    const opus = h.dir.addModel(ANTHROPIC, 'opus');
    const sonnet = h.dir.addModel(ANTHROPIC, 'sonnet');
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const catalog = h.module.catalog;
    if (!catalog) throw new Error('catalog expected with a directory');
    const from = { providerId: ANTHROPIC, modelId: opus, credentialId: null };
    const access = (crosses: boolean) =>
      agentUpdateAccess(
        { patch: { modelId: 'x' } },
        {
          permissions,
          fallbackAllowCrossing: false,
          tools: [],
          modelChangeCrosses: crosses,
          fallbackChangeCrosses: false,
        },
      );
    const toApi = catalog.crosses(from, {
      ...from,
      credentialId: 'crd_01JF0000000000000000000002',
    });
    const toOpenAi = catalog.crosses(from, {
      providerId: OPENAI,
      modelId: gpt,
      credentialId: null,
    });
    const sameSource = catalog.crosses(from, { ...from, modelId: sonnet });
    expect([toApi, toOpenAi, sameSource]).toEqual([true, true, false]);
    expect(access(toApi)).toBe('remote-with-approval');
    expect(access(sameSource)).toBe('remote-allowed');
    // Clearing the model moves no call anywhere.
    expect(catalog.crosses(from, { providerId: null, modelId: null, credentialId: null })).toBe(
      false,
    );
  });

  it('L04 §7: an agent with no model is compared with the default chat model it would run on; nothing resolvable counts as crossing', () => {
    h = policyHarness();
    h.dir.addConnection(OLLAMA, { source: 'local' });
    h.dir.addConnection(OPENAI);
    const llama = h.dir.addModel(OLLAMA, 'llama3', { tier: 'local' });
    const qwen = h.dir.addModel(OLLAMA, 'qwen3', { tier: 'local' });
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    h.module.service.setDefault({ role: 'chat', modelId: llama }, LOCAL);
    const catalog = h.module.catalog;
    if (!catalog) throw new Error('catalog expected with a directory');
    const none = { providerId: null, modelId: null, credentialId: null };
    // The hostile change: a model-less agent (it would run on local Ollama) set to billed OpenAI.
    expect(catalog.crosses(none, { providerId: OPENAI, modelId: gpt, credentialId: null })).toBe(
      true,
    );
    expect(catalog.crosses(none, { providerId: OLLAMA, modelId: qwen, credentialId: null })).toBe(
      false,
    );
    h.dir.setStatus(OLLAMA, 'error');
    h.dir.setStatus(OPENAI, 'error');
    expect(catalog.crosses(none, { providerId: OLLAMA, modelId: qwen, credentialId: null })).toBe(
      true,
    );
  });

  it('L04 AC 38 / AC 41: setDefault for title is local-only; chat to another connection needs approval; within the connection it applies', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    h.dir.addConnection(ANTHROPIC);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const mini = h.dir.addModel(OPENAI, 'gpt-5-mini');
    const opus = h.dir.addModel(ANTHROPIC, 'opus');
    h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    const loader = h.module.accessLoader;
    const tag = (input: { role: 'chat' | 'title'; modelId: string | null }) =>
      setDefaultAccess(input, loader.load(input));
    expect(tag({ role: 'title', modelId: gpt })).toBe('local-only');
    expect(tag({ role: 'chat', modelId: opus })).toBe('remote-with-approval');
    expect(tag({ role: 'chat', modelId: mini })).toBe('remote-allowed');
    // No stored `coding`: compared with what `coding` resolves to now (`chat`, on OpenAI).
    expect(loader.load({ role: 'coding', modelId: opus })).toEqual({ crosses: true });
    expect(loader.load({ role: 'coding', modelId: mini })).toEqual({ crosses: false });
    // An input it cannot read loads nothing (fails closed).
    expect(loader.load({ role: 'boss', modelId: opus })).toBeUndefined();
    expect(setDefaultAccess({ role: 'chat' }, undefined)).toBe('local-only');
  });

  it('L04 §7: with no chat or coding default and nothing resolvable, a device setting one needs approval', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI, { status: 'disconnected' });
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const input = { role: 'chat', modelId: gpt } as const;
    expect(setDefaultAccess(input, h.module.accessLoader.load(input))).toBe('remote-with-approval');
  });
});
