import { afterEach, describe, expect, it } from 'vitest';
import { ANTHROPIC, OPENAI, model, policyHarness, type PolicyHarness } from './testing';

let h: PolicyHarness;
afterEach(() => h.close());

const LOCAL = 'local-desktop' as const;

function parts(harness: PolicyHarness) {
  const { catalog, modelCheck } = harness.module;
  if (!catalog || !modelCheck) throw new Error('expected a directory');
  return { catalog, modelCheck };
}

describe("agents' ModelCatalog and the engine's ModelCheck (L10 §6, L06 §3)", () => {
  it('modelStatus: ok on a connected connection, provider-disconnected otherwise, missing without a listed row', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const old = h.dir.addModel(OPENAI, 'gpt-4', { available: false });
    const off = h.dir.addModel(OPENAI, 'gpt-5-pro', { enabled: false });
    const { catalog } = parts(h);
    expect(catalog.status(OPENAI, gpt)).toBe('ok');
    expect(catalog.status(OPENAI, old)).toBe('missing');
    // A model the user disabled cannot be called (§5.8 `usableModel`): not `ok`.
    expect(catalog.status(OPENAI, off)).toBe('missing');
    expect(catalog.isModelAvailable(off, OPENAI)).toBe(false);
    expect(catalog.status(OPENAI, model(OPENAI, 'none'))).toBe('missing');
    // A model id that is not on the agent's provider is not that provider's model.
    expect(catalog.status(ANTHROPIC, gpt)).toBe('missing');
    h.dir.setStatus(OPENAI, 'error');
    expect(catalog.status(OPENAI, gpt)).toBe('provider-disconnected');
    expect(catalog.isModelAvailable(gpt, OPENAI)).toBe(false);
  });

  it('L10 AC 21 (second half, catalogue side): with a connected provider the default chat model is ModelDefaults.chat and its status is ok', () => {
    h = policyHarness();
    const { catalog } = parts(h);
    expect(catalog.defaultChat()).toBeNull();
    h.dir.addConnection(OPENAI);
    h.dir.addModel(OPENAI, 'gpt-5');
    const mini = h.dir.addModel(OPENAI, 'gpt-5-mini', { tier: 'fast' });
    h.module.service.setDefault({ role: 'chat', modelId: mini }, LOCAL);
    expect(catalog.defaultChat()).toEqual({ providerId: OPENAI, modelId: mini });
    expect(catalog.status(OPENAI, mini)).toBe('ok');
  });

  it('L06 model.unavailable: the check refuses an unknown, unlisted, disabled or disconnected model, or one on another connection', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    h.dir.addConnection(ANTHROPIC, { status: 'disconnected', source: null });
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const opus = h.dir.addModel(ANTHROPIC, 'opus');
    const off = h.dir.addModel(OPENAI, 'gpt-5-pro', { enabled: false });
    const { modelCheck } = parts(h);
    expect(modelCheck.isAvailable(off, OPENAI)).toBe(false);
    expect(modelCheck.isAvailable(gpt, null)).toBe(true);
    expect(modelCheck.isAvailable(gpt, OPENAI)).toBe(true);
    expect(modelCheck.isAvailable(gpt, ANTHROPIC)).toBe(false);
    expect(modelCheck.isAvailable(opus, null)).toBe(false);
    expect(modelCheck.isAvailable(model(OPENAI, 'none'), null)).toBe(false);
  });
});
