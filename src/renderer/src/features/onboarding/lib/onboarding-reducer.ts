export const STEPS = ['welcome', 'connect', 'team', 'ready'] as const;
export type StepId = (typeof STEPS)[number];
export const LAST_STEP = STEPS.length - 1;

export const PROVIDER_CHOICES = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'ollama',
  'other',
] as const;
export type ProviderChoice = (typeof PROVIDER_CHOICES)[number] | 'copilot';

/**
 * The connect card (L26 §5.9): `invalid` = the provider refused the key (auth); `error` = no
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
  provider: ProviderChoice | null;
  /**
   * Never the key itself (L26 AC 10): the field is uncontrolled and its value goes straight to
   * the Secure Form. Only "something key-shaped was typed" is kept.
   */
  keyFilled: boolean;
  /** "Other": the endpoint's base URL (not a secret). */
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
  | { type: 'keyEdited'; filled: boolean }
  | { type: 'setBaseUrl'; baseUrl: string }
  | { type: 'testStart' }
  | { type: 'testDone'; outcome: TestOutcome; provider?: ProviderChoice }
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

/** Whether "Test" can run: a key-shaped key, nothing for Ollama, a URL (key optional) for Other. */
export function canTest(state: OnboardingState): boolean {
  if (!state.provider || state.keyStatus === 'testing' || state.keyStatus === 'ok') return false;
  if (state.provider === 'ollama') return true;
  if (state.provider === 'copilot') return false;
  if (state.provider === 'other') return /^https?:\/\/\S+$/.test(state.baseUrl.trim());
  return state.keyFilled;
}

const clampStep = (step: number) => Math.min(LAST_STEP, Math.max(0, step));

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
      if (state.provider === action.provider) return state;
      return {
        ...state,
        provider: action.provider,
        keyFilled: false,
        baseUrl: '',
        keyStatus: 'idle',
        models: null,
      };
    case 'keyEdited':
      if (state.keyStatus === 'testing') return { ...state, keyFilled: action.filled };
      return { ...state, keyFilled: action.filled, keyStatus: 'idle', models: null };
    case 'setBaseUrl':
      if (state.keyStatus === 'testing') return state;
      return { ...state, baseUrl: action.baseUrl, keyStatus: 'idle', models: null };
    case 'testStart':
      return state.provider ? { ...state, keyStatus: 'testing' } : state;
    case 'testDone':
      if (state.keyStatus !== 'testing' || (action.provider && state.provider !== action.provider))
        return state;
      return {
        ...state,
        keyStatus: action.outcome.status,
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
