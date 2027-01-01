import { describe, expect, it } from 'vitest';
import { NativeEffortSchema } from './model';

describe('NativeEffort.param (L04 §2.6, §7)', () => {
  it('accepts the dotted providerOptions paths of the §5.6 families', () => {
    for (const param of [
      'anthropic.effort',
      'anthropic.thinking.budgetTokens',
      'google.thinkingConfig.thinkingLevel',
      'openaiCompatible.reasoningEffort',
      'openrouter.reasoning.enabled',
      'ollama.think',
    ]) {
      expect(NativeEffortSchema.safeParse({ kind: 'effort', param, value: 'high' }).success).toBe(
        true,
      );
    }
  });

  it('refuses a path that could walk the prototype or is not a plain dotted identifier', () => {
    for (const param of [
      '__proto__.polluted',
      'openai.__proto__',
      'openai.constructor.prototype',
      'prototype',
      'openai..effort',
      '.openai',
      'openai.',
      'a.b.c.d.e.f',
      'openai.reasoning-effort',
    ]) {
      expect(NativeEffortSchema.safeParse({ kind: 'toggle', param, on: true }).success, param).toBe(
        false,
      );
    }
  });
});
