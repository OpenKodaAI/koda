import type { TestOutcome } from '@/features/providers';
import { describe, expect, it } from 'vitest';
import {
  initialOnboarding,
  canTest,
  LAST_STEP,
  onboardingReducer as reduce,
  type OnboardingState,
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
    expect(reduce(at(2), { type: 'goto', step: 1 })).toMatchObject({ step: 1, direction: -1 });
    expect(reduce(at(0), { type: 'goto', step: 99 })).toMatchObject({
      step: LAST_STEP,
      direction: 1,
    });
  });
});

describe('onboardingReducer: what the field holds (L26 §5.9)', () => {
  const edit = (state: OnboardingState, owner?: 'openai' | 'anthropic') =>
    reduce(state, { type: 'keyEdited', filled: true, ...(owner ? { owner } : {}) });

  it('L26 AC 10: holds whether a key was typed and whose it is, never the key', () => {
    const state = edit(initialOnboarding, 'openai');
    expect(state).toMatchObject({ provider: 'openai', keyFilled: true, keyStatus: 'idle' });
    expect(canTest(state)).toBe(true);
    expect(Object.keys(state)).not.toContain('key');
  });

  it('waits for an owner when the key has none, and keeps the one the person chose', () => {
    const anybody = edit(initialOnboarding);
    expect(anybody.provider).toBeNull();
    expect(canTest(anybody)).toBe(false);
    const said = reduce(anybody, { type: 'selectProvider', provider: 'mistral' });
    expect(canTest(said)).toBe(true);
    expect(edit(said).provider).toBe('mistral');
    expect(edit(said, 'anthropic').provider).toBe('anthropic');
  });

  it('takes an address, and lets it go when a key takes its place', () => {
    const address = reduce(initialOnboarding, {
      type: 'keyEdited',
      filled: true,
      baseUrl: 'https://llm.example.com/v1',
    });
    expect(address).toMatchObject({ provider: 'other', baseUrl: 'https://llm.example.com/v1' });
    expect(canTest(address)).toBe(true);
    expect(edit(address)).toMatchObject({ provider: null, baseUrl: '' });
  });

  it('tests: testing, then ok with the model count, invalid, error or not running', () => {
    const state = reduce(edit(initialOnboarding, 'anthropic'), {
      type: 'testStart',
      provider: 'anthropic',
    });
    expect(state.keyStatus).toBe('testing');
    expect(canTest(state)).toBe(false);
    const done = (status: TestOutcome['status'], models?: number) =>
      reduce(state, {
        type: 'testDone',
        provider: 'anthropic',
        outcome: { status, ...(models ? { models } : {}) },
      });
    expect(done('ok', 3)).toMatchObject({ keyStatus: 'ok', models: 3, keyFilled: false });
    expect(done('invalid')).toMatchObject({ keyStatus: 'invalid', models: null });
    expect(done('error').keyStatus).toBe('error');
    expect(done('not_running').keyStatus).toBe('not_running');
  });

  it('ignores a result that arrives when no test is running', () => {
    const state = reduce(initialOnboarding, { type: 'selectProvider', provider: 'openai' });
    expect(
      reduce(state, { type: 'testDone', provider: 'openai', outcome: { status: 'ok' } }).keyStatus,
    ).toBe('idle');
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

it('L26 AC 18: never present a stale probe as the chosen provider or accept a key for a CLI-only provider', () => {
  const choose = reduce(initialOnboarding, { type: 'selectProvider', provider: 'copilot' });
  expect(canTest({ ...choose, keyFilled: true })).toBe(false);
  const testing = reduce(choose, { type: 'testStart', provider: 'copilot' });
  expect(
    reduce(testing, { type: 'testDone', provider: 'openai', outcome: { status: 'ok', models: 3 } }),
  ).toBe(testing);
});
