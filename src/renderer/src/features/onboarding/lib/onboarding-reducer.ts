import type { ProviderBrand } from '@/domain';

/** Who starts, what they think with, and off they go (L26 §5.9). */
export const STEPS = ['team', 'connect', 'ready'] as const;
export type StepId = (typeof STEPS)[number];
export const LAST_STEP = STEPS.length - 1;

/** Whose key the field takes, in the order of their marks. */
export const KEY_BRANDS = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'openrouter',
  'mistral',
  'deepseek',
] as const satisfies readonly ProviderBrand[];

/** A brand, or an address that the person typed. */
export type ProviderChoice = ProviderBrand | 'other';

/**
 * How the last try went (L26 §5.9): `invalid` = the provider refused the key (auth); `error` = no
 * answer (network, timeout) with Retry; `not_running` = no local Ollama.
 */
export type KeyStatus = 'idle' | 'testing' | 'ok' | 'invalid' | 'error' | 'not_running';

/** What a test reported: its status and, when connected, how many models the provider lists. */
export interface TestOutcome {
  status: Exclude<KeyStatus, 'idle' | 'testing'>;
  models?: number;
}

/** Starter teammates preselected on the team step. */
export const DEFAULT_TEAM = ['lead', 'builder', 'reviewer'];

export interface OnboardingState {
  step: number;
  /** 1 when moving forward, -1 when going back; drives the slide direction. */
  direction: 1 | -1;
  /** Whose key it is: read from the key itself, or said by the person. */
  provider: ProviderChoice | null;
  /**
   * Never the key itself (L26 AC 10): the field is uncontrolled and its value goes straight to
   * the Secure Form. Only "something key-shaped was typed" is kept.
   */
  keyFilled: boolean;
  /** The address of an endpoint (not a secret); empty while the field holds a key. */
  baseUrl: string;
  keyStatus: KeyStatus;
  /** Models the connected provider lists ("Connected · N models"); null until connected. */
  models: number | null;
  /** Ids of the starter teammates picked so far. */
  team: string[];
}

export type OnboardingAction =
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'goto'; step: number }
  | { type: 'selectProvider'; provider: ProviderChoice }
  /** `owner`: whose key the text says it is; `baseUrl`: the text is an address. */
  | { type: 'keyEdited'; filled: boolean; owner?: ProviderBrand; baseUrl?: string }
  | { type: 'testStart'; provider: ProviderChoice }
  | { type: 'testDone'; outcome: TestOutcome; provider: ProviderChoice }
  | { type: 'toggleTeammate'; id: string };

export const initialOnboarding: OnboardingState = {
  step: 0,
  direction: 1,
  provider: null,
  keyFilled: false,
  baseUrl: '',
  keyStatus: 'idle',
  models: null,
  team: DEFAULT_TEAM,
};

/** Whether the field can be tried: a key with an owner, or an address. */
export function canTest(state: OnboardingState): boolean {
  if (!state.provider || state.keyStatus === 'testing' || state.keyStatus === 'ok') return false;
  if (state.provider === 'ollama' || state.provider === 'copilot') return false;
  if (state.provider === 'other') return state.baseUrl !== '';
  return state.keyFilled;
}

const clampStep = (step: number) => Math.min(LAST_STEP, Math.max(0, step));

function edited(
  state: OnboardingState,
  action: Extract<OnboardingAction, { type: 'keyEdited' }>,
): OnboardingState {
  // An address that became a key has no owner yet; a chosen brand stays chosen.
  const kept = state.provider === 'other' ? null : state.provider;
  return {
    ...state,
    provider: action.baseUrl ? 'other' : (action.owner ?? kept),
    baseUrl: action.baseUrl ?? '',
    keyFilled: action.filled,
    ...(state.keyStatus === 'testing' ? {} : { keyStatus: 'idle', models: null }),
  };
}

export function onboardingReducer(
  state: OnboardingState,
  action: OnboardingAction,
): OnboardingState {
  switch (action.type) {
    case 'next':
      return state.step === LAST_STEP ? state : { ...state, step: state.step + 1, direction: 1 };
    case 'back':
      return state.step === 0 ? state : { ...state, step: state.step - 1, direction: -1 };
    case 'goto': {
      const step = clampStep(action.step);
      if (step === state.step) return state;
      return { ...state, step, direction: step > state.step ? 1 : -1 };
    }
    case 'selectProvider':
      if (state.provider === action.provider || state.keyStatus === 'testing') return state;
      return {
        ...state,
        provider: action.provider,
        baseUrl: '',
        keyStatus: 'idle',
        models: null,
      };
    case 'keyEdited':
      return edited(state, action);
    case 'testStart':
      return { ...state, provider: action.provider, keyStatus: 'testing', models: null };
    case 'testDone':
      if (state.keyStatus !== 'testing' || state.provider !== action.provider) return state;
      return {
        ...state,
        keyStatus: action.outcome.status,
        keyFilled: action.outcome.status === 'ok' ? false : state.keyFilled,
        models: action.outcome.status === 'ok' ? (action.outcome.models ?? 0) : null,
      };
    case 'toggleTeammate': {
      const has = state.team.includes(action.id);
      return {
        ...state,
        team: has ? state.team.filter((id) => id !== action.id) : [...state.team, action.id],
      };
    }
  }
}
