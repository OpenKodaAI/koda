import { afterEach, describe, expect, it } from 'vitest';
import { ANTHROPIC, OLLAMA, OPENAI, policyHarness, type PolicyHarness } from './testing';

let h: PolicyHarness;
afterEach(() => h.close());

const LOCAL = 'local-desktop' as const;

/** Runs a hook the way providers does: inside its own write transaction. */
function inTx(fn: Parameters<PolicyHarness['db']['write']>[0]) {
  h.db.write(fn);
}

describe('DefaultsHooks (L04 §5.8, R99)', () => {
  it('L04 AC 22 (event half): removing the connection of the chat default re-resolves chat by the chain and emits provider.defaults_changed', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    h.dir.addConnection(ANTHROPIC);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const opus = h.dir.addModel(ANTHROPIC, 'opus');
    h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    h.module.service.setDefault({ role: 'coding', modelId: opus }, LOCAL);
    const head = h.feed.head();
    // The hook runs in the removal transaction, while the rows may still be there.
    inTx((tx) => h.module.hooks.onConnectionRemoved(tx, OPENAI, LOCAL));
    expect(h.module.service.defaults()).toMatchObject({ chat: opus, coding: opus });
    expect(h.changes().at(-1)).toEqual({ role: 'chat', fromModelId: gpt, toModelId: opus });
    expect(h.feed.head()).toBeGreaterThan(head);
  });

  it('L04 AC 38 (removal half): a title or fast default on the removed connection becomes null, never the new chat model', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    h.dir.addConnection(OLLAMA, { source: 'local' });
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const llama = h.dir.addModel(OLLAMA, 'llama3', { tier: 'flagship' });
    for (const role of ['chat', 'title', 'fast'] as const) {
      h.module.service.setDefault({ role, modelId: gpt }, LOCAL);
    }
    h.dir.removeConnection(OPENAI);
    inTx((tx) => h.module.hooks.onConnectionRemoved(tx, OPENAI, LOCAL));
    expect(h.module.service.defaults()).toMatchObject({ chat: llama, title: null, fast: null });
    expect(h.changes().slice(-3)).toEqual([
      { role: 'chat', fromModelId: gpt, toModelId: llama },
      { role: 'fast', fromModelId: gpt, toModelId: null },
      { role: 'title', fromModelId: gpt, toModelId: null },
    ]);
    // The next one-shot title of the Ollama session uses the Ollama model.
    expect(h.module.policy.resolveRole('title', { forModelId: llama })?.modelId).toBe(llama);
  });

  it('with no other connected model, chat on the removed connection becomes null', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    inTx((tx) => h.module.hooks.onConnectionRemoved(tx, OPENAI, LOCAL));
    expect(h.module.service.defaults().chat).toBeNull();
    expect(h.changes().at(-1)).toEqual({ role: 'chat', fromModelId: gpt, toModelId: null });
  });

  it('R99: the first connected connection fills unset chat and coding with its first enabled flagship, once', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    h.dir.addModel(OPENAI, 'gpt-5-mini', { tier: 'fast' });
    h.dir.addModel(OPENAI, 'gpt-4', { tier: 'flagship', enabled: false });
    const gpt = h.dir.addModel(OPENAI, 'gpt-5', { tier: 'flagship' });
    inTx((tx) => h.module.hooks.onFirstConnected(tx, OPENAI, 'system'));
    expect(h.module.service.defaults()).toMatchObject({ chat: gpt, coding: gpt, fast: null });
    expect(h.changes()).toEqual([
      { role: 'chat', fromModelId: null, toModelId: gpt },
      { role: 'coding', fromModelId: null, toModelId: gpt },
    ]);
    // A second connection leaves the set roles alone.
    h.dir.addConnection(ANTHROPIC);
    h.dir.addModel(ANTHROPIC, 'opus');
    inTx((tx) => h.module.hooks.onFirstConnected(tx, ANTHROPIC, 'system'));
    expect(h.module.service.defaults().chat).toBe(gpt);
    expect(h.changes()).toHaveLength(2);
  });

  it('R99: onModelsUsable fills unset chat and coding like the first connect and is idempotent', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5', { tier: 'flagship' });
    inTx((tx) => h.module.hooks.onModelsUsable(tx, OPENAI, 'system'));
    inTx((tx) => h.module.hooks.onModelsUsable(tx, OPENAI, 'system'));
    expect(h.module.service.defaults()).toMatchObject({ chat: gpt, coding: gpt });
    expect(h.changes()).toHaveLength(2);
  });

  it('without a flagship the first enabled model is taken', () => {
    h = policyHarness();
    h.dir.addConnection(OLLAMA, { source: 'local' });
    const llama = h.dir.addModel(OLLAMA, 'llama3', { tier: 'local' });
    inTx((tx) => h.module.hooks.onFirstConnected(tx, OLLAMA, 'system'));
    expect(h.module.service.defaults().chat).toBe(llama);
  });

  it('a fast or title model that is disabled or no longer listed becomes null', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    const mini = h.dir.addModel(OPENAI, 'gpt-5-mini');
    h.module.service.setDefault({ role: 'chat', modelId: gpt }, LOCAL);
    h.module.service.setDefault({ role: 'title', modelId: gpt }, LOCAL);
    h.module.service.setDefault({ role: 'fast', modelId: mini }, LOCAL);
    inTx((tx) => h.module.hooks.onModelsWithdrawn(tx, [gpt], LOCAL));
    expect(h.module.service.defaults()).toMatchObject({ chat: gpt, title: null, fast: mini });
    expect(h.changes().at(-1)).toEqual({ role: 'title', fromModelId: gpt, toModelId: null });
  });

  it('a hook writes in the caller transaction: a rollback leaves the defaults unchanged', () => {
    h = policyHarness();
    h.dir.addConnection(OPENAI);
    const gpt = h.dir.addModel(OPENAI, 'gpt-5');
    expect(() =>
      h.db.write((tx) => {
        h.module.hooks.onFirstConnected(tx, OPENAI, 'system');
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(h.module.service.defaults().chat).toBeNull();
    expect(h.changes()).toEqual([]);
    inTx((tx) => h.module.hooks.onFirstConnected(tx, OPENAI, 'system'));
    expect(h.module.service.defaults().chat).toBe(gpt);
  });
});
