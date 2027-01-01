import { afterEach, describe, expect, it } from 'vitest';
import { ModelDefaultsSchema } from '@koda/contracts/entities/model';
import { OLLAMA, OPENAI, model, policyHarness, type PolicyHarness } from './testing';

let h: PolicyHarness;
afterEach(() => h.close());

const LOCAL = 'local-desktop' as const;
const feedRows = () =>
  h.db.conn.prepare("select count(*) from change_feed where topic = 'providers'").pluck().get();

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe('providers.defaults and the setters (L04 §5.8, §5.9, §2.9)', () => {
  it('a fresh install has no role models, medium effort and the fallback on without consent', () => {
    h = policyHarness();
    const value = h.module.service.defaults();
    expect(ModelDefaultsSchema.parse(value)).toEqual({
      chat: null,
      coding: null,
      fast: null,
      title: null,
      fallback: { modelId: null, enabled: true, allowCrossing: false },
      effort: 'medium',
    });
  });

  it('missing model defaults withhold crossing consent without persisting a new unsigned row', () => {
    h = policyHarness();
    const initial = h.module.service.defaults();
    h.db.conn.prepare('delete from model_defaults').run();
    expect(h.module.service.defaults()).toEqual(initial);
    expect(h.db.conn.prepare('select id from model_defaults').get()).toBeUndefined();
  });

  it('setDefault stores a connected, available model, emits provider.defaults_changed and publishes providers', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const result = h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    expect(result.value.chat).toBe(gpt);
    expect(result.changeSeq).toBe(h.feed.head());
    expect(h.changes()).toEqual([{ role: 'chat', fromModelId: null, toModelId: gpt }]);
    // The same value again is no change: no event, no feed row, the head as changeSeq.
    const rows = feedRows();
    const again = h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    expect(again.changeSeq).toBe(h.feed.head());
    expect(feedRows()).toBe(rows);
    expect(h.changes()).toHaveLength(1);
  });

  it('L06/L04 §6: setDefault refuses with model.unavailable a model with no row, not available, not enabled or on a disconnected connection', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    h.dir.addConnection(OLLAMA, { status: 'error', source: 'local' });
    const gone = h.dir.addModel(OPENAI, 'gpt-4', { available: false });
    const down = h.dir.addModel(OLLAMA, 'llama3');
    const embed = h.dir.addModel(OPENAI, 'embed', { kind: 'embedding' });
    const off = h.dir.addModel(OPENAI, 'gpt-5-pro', { enabled: false });
    for (const modelId of [model(OPENAI, 'nope'), gone, down, embed, off]) {
      expect(code(() => h.module.service.setDefault({ role: 'coding', modelId }, LOCAL))).toBe(
        'model.unavailable',
      );
    }
    expect(h.module.service.defaults().coding).toBeNull();
    expect(h.changes()).toEqual([]);
  });

  it('clears fast and title with null (event toModelId null), never chat or coding', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const mini = h.dir.addModel(OPENAI, 'gpt-5-mini', { tier: 'fast' });
    h.module.service.setDefault({ role: 'title', modelId: mini }, LOCAL);
    const cleared = h.module.service.setDefault({ role: 'title', modelId: null }, LOCAL);
    expect(cleared.value.title).toBeNull();
    expect(h.changes().at(-1)).toEqual({ role: 'title', fromModelId: mini, toModelId: null });
    expect(code(() => h.module.service.setDefault({ role: 'chat', modelId: null }, LOCAL))).toBe(
      'rpc.invalid_input',
    );
  });

  it('setFallback stores the model, the switch and the consent; allowCrossing absent keeps it for the same provider only', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    h.dir.addConnection(OLLAMA, { source: 'local' });
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const mini = h.dir.addModel(OPENAI, 'gpt-5-mini');
    const llama = h.dir.addModel(OLLAMA, 'llama3');
    let value = h.module.service.setFallback(
      { modelId: gpt, enabled: true, allowCrossing: true },
      LOCAL,
    ).value;
    expect(value.fallback).toEqual({ modelId: gpt, enabled: true, allowCrossing: true });
    // Another model of the same connection: the consent named that provider and still holds.
    value = h.module.service.setFallback({ modelId: mini, enabled: true }, LOCAL).value;
    expect(value.fallback).toEqual({ modelId: mini, enabled: true, allowCrossing: true });
    // §5.9: the consent was given for one provider; another provider (or none) drops it.
    value = h.module.service.setFallback({ modelId: llama, enabled: true }, LOCAL).value;
    expect(value.fallback).toEqual({ modelId: llama, enabled: true, allowCrossing: false });
    h.module.service.setFallback({ modelId: llama, enabled: true, allowCrossing: true }, LOCAL);
    value = h.module.service.setFallback({ modelId: null, enabled: false }, LOCAL).value;
    expect(value.fallback).toEqual({ modelId: null, enabled: false, allowCrossing: false });
    value = h.module.service.setFallback({ modelId: gpt, enabled: true }, LOCAL).value;
    expect(value.fallback.allowCrossing).toBe(false);
    expect(
      code(() =>
        h.module.service.setFallback({ modelId: model(OPENAI, 'x'), enabled: true }, LOCAL),
      ),
    ).toBe('model.unavailable');
    // L10 §5.1: a model the user never enabled is not a choice.
    const off = h.dir.addModel(OPENAI, 'gpt-5-pro', { enabled: false });
    expect(code(() => h.module.service.setFallback({ modelId: off, enabled: true }, LOCAL))).toBe(
      'model.unavailable',
    );
    // The fallback is not a role: no `provider.defaults_changed`.
    expect(h.changes()).toEqual([]);
  });

  it('setDefaultEffort stores any ladder level', () => {
    h = policyHarness();
    const result = h.module.service.setDefaultEffort({ effort: 'xhigh' }, LOCAL);
    expect(result.value.effort).toBe('xhigh');
    expect(h.db.conn.prepare('select rev from model_defaults').pluck().get()).toBe(2);
  });

  it('without providers composed, every model is refused and the defaults still answer', () => {
    h = policyHarness({ noDirectory: true });
    expect(
      code(() =>
        h.module.service.setDefault({ role: 'chat', modelId: model(OPENAI, 'gpt-5') }, LOCAL),
      ),
    ).toBe('model.unavailable');
    expect(h.module.service.setDefaultEffort({ effort: 'low' }, LOCAL).value.effort).toBe('low');
    expect(h.module.catalog).toBeUndefined();
    expect(h.module.modelCheck).toBeUndefined();
  });
});

describe('providers.modelUsage (L04 §3)', () => {
  it('L04 AC 30: lists an agent using the model as primary, one as fallback, and the default roles', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const mini = h.dir.addModel(OPENAI, 'gpt-5-mini');
    h.agents.add({ id: 'agt_01JF0000000000000000000001', name: 'Rune', modelId: gpt });
    h.agents.add({
      id: 'agt_01JF0000000000000000000002',
      name: 'Nova',
      modelId: mini,
      fallbackModelId: gpt,
    });
    h.agents.add({ id: 'agt_01JF0000000000000000000003', name: 'Bob', modelId: mini });
    h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    h.module.service.setDefault({ role: 'title', modelId: gpt }, LOCAL);
    h.module.service.setDefault({ role: 'coding', modelId: mini }, LOCAL);
    expect(h.module.service.modelUsage({ modelId: gpt })).toEqual({
      agents: [
        { id: 'agt_01JF0000000000000000000001', name: 'Rune', as: 'primary' },
        { id: 'agt_01JF0000000000000000000002', name: 'Nova', as: 'fallback' },
      ],
      defaults: ['chat', 'title'],
    });
  });

  it('a model id without a models row is provider.model_not_found', () => {
    h = policyHarness();
    expect(code(() => h.module.service.modelUsage({ modelId: model(OPENAI, 'none') }))).toBe(
      'provider.model_not_found',
    );
  });
});
