import { afterEach, describe, expect, it } from 'vitest';
import { sameRole } from './resolve';
import { ANTHROPIC, OLLAMA, OPENAI, policyHarness, type PolicyHarness } from './testing';

let h: PolicyHarness;
afterEach(() => h.close());

const LOCAL = 'local-desktop' as const;

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe('resolveRole (L04 §5.8)', () => {
  it('follows role → chat → the first enabled flagship of the first connected connection', () => {
    h = policyHarness();
    h.dir.addConnection(ANTHROPIC, { status: 'disconnected', source: null });
    h.dir.addModel(ANTHROPIC, 'claude', { tier: 'flagship' });
    h.dir.addConnection(OPENAI);
    h.dir.addModel(OPENAI, 'gpt-5-mini', { tier: 'fast' });
    const gpt = h.dir.addModel(OPENAI, 'gpt-5', { tier: 'flagship' });
    const { policy, service } = h.module;
    // Nothing stored: the first flagship of the first connected connection.
    expect(policy.resolveRole('chat')).toEqual({ modelId: gpt, runtime: 'native' });
    const mini = `${OPENAI}:gpt-5-mini`;
    service.setDefault({ role: 'chat', modelId: mini }, LOCAL);
    expect(policy.resolveRole('coding')?.modelId).toBe(mini);
    // A disabled role model falls through to chat.
    service.setDefault({ role: 'coding', modelId: gpt }, LOCAL);
    expect(policy.resolveRole('coding')?.modelId).toBe(gpt);
    h.dir.patchModel(gpt, { enabled: false });
    expect(policy.resolveRole('coding')?.modelId).toBe(mini);
  });

  it('chat and coding with nothing connected fail provider.no_model; fast and title are null', () => {
    h = policyHarness();
    expect(code(() => h.module.policy.resolveRole('chat'))).toBe('provider.no_model');
    expect(code(() => h.module.policy.resolveRole('coding'))).toBe('provider.no_model');
    expect(h.module.policy.resolveRole('fast')).toBeNull();
    expect(h.module.policy.resolveRole('title')).toBeNull();
  });

  it('L04 AC 28: with only a cli credential whose runtime lacks oneShot, title and fast resolve to null; with a native model connected, that model is used', () => {
    h = policyHarness();
    h.dir.addConnection(ANTHROPIC, { source: 'subscription' });
    const cli = h.dir.addModel(ANTHROPIC, 'claude-opus', { runtime: 'claude-cli' });
    h.module.service.setDefault({ role: 'chat', modelId: cli }, LOCAL);
    expect(h.module.policy.resolveRole('title')).toBeNull();
    expect(h.module.policy.resolveRole('fast')).toBeNull();
    expect(h.module.policy.resolveRole('title', { forModelId: cli })).toBeNull();
    // Agent runs on the subscription still resolve.
    expect(h.module.policy.resolveRole('chat')?.runtime).toBe('claude-cli');

    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    expect(h.module.policy.resolveRole('title')).toEqual({ modelId: gpt, runtime: 'native' });
    expect(h.module.policy.resolveRole('fast')).toEqual({ modelId: gpt, runtime: 'native' });
  });

  it('L04 AC 38: a session on a local Ollama model with chat on OpenAI and no title gets its own model, never OpenAI; an explicit title model is the consent', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    h.dir.addConnection(OLLAMA, { source: 'local' });
    const llama = h.dir.addModel(OLLAMA, 'llama3', { tier: 'local' });
    h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    for (const role of ['title', 'fast'] as const) {
      expect(h.module.policy.resolveRole(role, { forModelId: llama })?.modelId).toBe(llama);
    }
    // Without a session behind the call the chain applies.
    expect(h.module.policy.resolveRole('title')?.modelId).toBe(gpt);
    h.module.service.setDefault({ role: 'title', modelId: gpt }, LOCAL);
    expect(h.module.policy.resolveRole('title', { forModelId: llama })?.modelId).toBe(gpt);
  });

  it('the boundary lets the fall-through reach P only through a fallback with consent', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    h.dir.addConnection(OLLAMA, { source: 'local' });
    const llama = h.dir.addModel(OLLAMA, 'llama3', { tier: 'local', runtime: 'claude-cli' });
    h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    // P does not qualify and chat is not reachable: the degraded rule.
    expect(h.module.policy.resolveRole('title', { forModelId: llama })).toBeNull();
    h.module.service.setFallback({ modelId: gpt, enabled: true, allowCrossing: true }, LOCAL);
    expect(h.module.policy.resolveRole('title', { forModelId: llama })?.modelId).toBe(gpt);
    // An agent with its own fallback (without consent) is not widened by the workspace one.
    const agentId = 'agt_01JF0000000000000000000001';
    h.agents.add({ id: agentId, providerId: OLLAMA, modelId: llama, fallbackModelId: gpt });
    expect(h.module.policy.resolveRole('title', { forModelId: llama, agentId })).toBeNull();
  });
});

describe('one-shot authority', () => {
  const cli = 'crd_01JF0000000000000000000001';
  const key = 'crd_01JF0000000000000000000002';
  const agentId = 'agt_01JF0000000000000000000001';

  function fixture() {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    h.dir.addCredential(key, OPENAI, 'api', true);
    h.dir.addCredential(cli, OPENAI, 'subscription');
    const modelId = h.dir.addModel(OPENAI, 'shared');
    h.agents.add({ id: agentId, providerId: OPENAI, credentialId: cli, modelId });
    const resolve = () => h.module.policy.resolveRole('title', { forModelId: modelId, agentId });
    const facts = {
      connectionId: OPENAI,
      credentialId: cli,
      installation: 'codex' as const,
      version: '1.0.0',
      revision: 'A',
      runtime: 'codex' as const,
      oneShot: true,
      hostId: null,
    };
    h.dir.facts = () => facts;
    return { facts, resolve, modelId };
  }

  it('L05 AC 33, L04 AC 28: uses a verified CLI pin on a shared slug only on that connection', () => {
    const { modelId, resolve, facts } = fixture();
    const initial = resolve()!;
    expect(sameRole(initial, resolve())).toBe(true);
    facts.revision = 'B';
    expect(sameRole(initial, resolve())).toBe(false);
    facts.revision = 'A';
    expect(resolve()).toMatchObject({
      modelId,
      runtime: 'codex',
      cli: { credentialId: cli, revision: 'A', installation: 'codex' },
    });
    expect(h.module.policy.resolveRole('fast', { forModelId: modelId, agentId })?.runtime).toBe(
      'codex',
    );
    expect(h.module.policy.resolveRole('title', { forModelId: modelId })).toEqual({
      modelId,
      runtime: 'native',
    });
    expect(h.module.policy.resolveRole('chat')).toEqual({ modelId, runtime: 'native' });
    facts.oneShot = false;
    expect(resolve()).toBeNull();
    facts.oneShot = true;
    expect(resolve()?.runtime).toBe('codex');
    h.dir.setStatus(OPENAI, 'error');
    expect(resolve()).toBeNull();
  });

  it('L04 AC 28: fails closed on stale flags, credentials, revisions, targets and installation kinds', () => {
    const { resolve, facts, modelId } = fixture();
    for (const change of [
      { oneShot: false },
      { connectionId: ANTHROPIC },
      { credentialId: key },
      { hostId: 'hst_other' },
      { version: null },
      { revision: '' },
      { installation: 'copilot' as const },
    ]) {
      h.dir.facts = () => ({ ...facts, ...change });
      expect(resolve()).toBeNull();
    }
    h.dir.facts = () => {
      throw new Error('runtime unavailable');
    };
    expect(resolve()).toBeNull();
    delete h.dir.facts;
    expect(resolve()).toBeNull();
    h.agents.add({ id: agentId, providerId: OPENAI, modelId, credentialId: 'missing' });
    expect(resolve()).toBeNull();
    h.dir.patchModel(modelId, { runtime: 'codex' });
    expect(h.module.policy.resolveRole('title')).toBeNull();
  });

  it('L04 AC 38: keeps implicit CLI choices within reach and scopes explicit consent to the chosen role', () => {
    const { modelId, facts } = fixture();
    h.dir.addCredential(cli, OPENAI, 'subscription', true);
    h.dir.patchModel(modelId, { runtime: 'codex' });
    h.dir.addConnection(OLLAMA, { source: 'local' });
    const local = h.dir.addModel(OLLAMA, 'local', { tier: 'local' });
    const { service, policy } = h.module;
    service.setDefault({ role: 'chat', modelId }, LOCAL);
    expect(policy.resolveRole('fast', { forModelId: local })?.modelId).toBe(local);
    service.setDefault({ role: 'fast', modelId }, LOCAL);
    expect(policy.resolveRole('fast', { forModelId: local })?.modelId).toBe(modelId);
    expect(policy.resolveRole('title', { forModelId: local })?.modelId).toBe(local);
    facts.oneShot = false;
    expect(policy.resolveRole('fast', { forModelId: local })?.modelId).toBe(local);
  });
});
