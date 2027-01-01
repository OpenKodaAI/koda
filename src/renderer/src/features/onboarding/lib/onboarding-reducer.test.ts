import { describe, expect, it } from 'vitest';
import {
  initialOnboarding,
  canTest,
  LAST_STEP,
  onboardingReducer as reduce,
  type OnboardingState,
  type TestOutcome,
} from './onboarding-reducer';

const at = (step: number): OnboardingState => ({ ...initialOnboarding, step });

describe('onboardingReducer: steps', () => {
  it('moves forward and back with a direction', () => {
    const next = reduce(initialOnboarding, { type: 'next' });
    expect(next).toMatchObject({ step: 1, direction: 1 });
    expect(reduce(next, { type: 'back' })).toMatchObject({ step: 0, direction: -1 });
  });

  it('stops at both ends', () => {
    expect(reduce(initialOnboarding, { type: 'back' })).toBe(initialOnboarding);
    const last = at(LAST_STEP);
    expect(reduce(last, { type: 'next' })).toBe(last);
  });

  it('jumps to a step, clamped, with the right direction', () => {
    expect(reduce(at(3), { type: 'goto', step: 1 })).toMatchObject({ step: 1, direction: -1 });
    expect(reduce(at(0), { type: 'goto', step: 99 })).toMatchObject({
      step: LAST_STEP,
      direction: 1,
    });
  });
});

describe('onboardingReducer: provider key (L26 §5.9)', () => {
  it('L26 AC 10: holds whether a key was typed, never the key; switching providers resets', () => {
    let state = reduce(initialOnboarding, { type: 'selectProvider', provider: 'openai' });
    state = reduce(state, { type: 'keyEdited', filled: true });
    expect(canTest(state)).toBe(true);
    state = reduce(state, { type: 'selectProvider', provider: 'anthropic' });
    expect(state).toMatchObject({ provider: 'anthropic', keyFilled: false, keyStatus: 'idle' });
    expect(Object.keys(state)).not.toContain('key');
  });

  it('tests: testing, then ok with the model count, invalid, error or not running', () => {
    let state = reduce(initialOnboarding, { type: 'selectProvider', provider: 'anthropic' });
    state = reduce(state, { type: 'keyEdited', filled: true });
    state = reduce(state, { type: 'testStart' });
    expect(state.keyStatus).toBe('testing');
    expect(canTest(state)).toBe(false);
    const done = (status: TestOutcome['status'], models?: number) =>
      reduce(state, { type: 'testDone', outcome: { status, ...(models ? { models } : {}) } });
    expect(done('ok', 3)).toMatchObject({ keyStatus: 'ok', models: 3 });
    expect(done('invalid')).toMatchObject({ keyStatus: 'invalid', models: null });
    expect(done('error').keyStatus).toBe('error');
    expect(done('not_running').keyStatus).toBe('not_running');
  });

  it('ignores a result that arrives when no test is running', () => {
    const state = reduce(initialOnboarding, { type: 'selectProvider', provider: 'openai' });
    expect(reduce(state, { type: 'testDone', outcome: { status: 'ok' } }).keyStatus).toBe('idle');
  });

  it('cannot test without a provider; Ollama needs no key; Other needs a URL', () => {
    expect(reduce(initialOnboarding, { type: 'testStart' }).keyStatus).toBe('idle');
    expect(canTest(reduce(initialOnboarding, { type: 'selectProvider', provider: 'ollama' }))).toBe(
      true,
    );
    let other = reduce(initialOnboarding, { type: 'selectProvider', provider: 'other' });
    expect(canTest(other)).toBe(false);
    other = reduce(other, { type: 'setBaseUrl', baseUrl: 'https://llm.example.com/v1' });
    expect(canTest(other)).toBe(true);
  });
});

describe('onboardingReducer: starter team', () => {
  it('starts with three teammates and toggles', () => {
    expect(initialOnboarding.team).toHaveLength(3);
    let state = reduce(initialOnboarding, { type: 'toggleTeammate', id: 'builder' });
    expect(state.team).toEqual(['lead', 'reviewer']);
    state = reduce(state, { type: 'toggleTeammate', id: 'analyst' });
    expect(state.team).toEqual(['lead', 'reviewer', 'analyst']);
  });
});

it('L26 AC 18: never present a stale subscription probe as the chosen provider or accept a key for a CLI-only provider', () => {
  const choose = reduce(initialOnboarding, { type: 'selectProvider', provider: 'copilot' });
  expect(canTest({ ...choose, keyFilled: true })).toBe(false);
  const testing = reduce(choose, { type: 'testStart' });
  expect(
    reduce(testing, { type: 'testDone', provider: 'openai', outcome: { status: 'ok', models: 3 } }),
  ).toBe(testing);
});
