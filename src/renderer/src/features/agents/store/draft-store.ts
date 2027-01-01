import { createStore, type StoreApi } from 'zustand/vanilla';
import type { AgentView } from '@/services';
import { sectionFields, type EditorSection } from '../lib/sections';

/** Shown for a temperature the agent leaves to the provider (`null`, L10 §2). */
export const DEFAULT_TEMPERATURE = 0.7;
/** Shown for an output limit the agent leaves to the model (`null`). */
export const DEFAULT_MAX_OUTPUT_TOKENS = 16_000;

/**
 * The editor's copy of an agent (`agents.get`, L30 §5.9 row 7): the view with the sliders' numbers
 * filled in. A default the user does not touch is never sent (only changed keys are saved).
 */
export interface AgentDraft extends AgentView {
  temperature: number;
  maxOutputTokens: number;
}

export function toDraft(agent: AgentView): AgentDraft {
  return {
    ...agent,
    temperature: agent.temperature ?? DEFAULT_TEMPERATURE,
    maxOutputTokens: agent.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
  };
}

export interface DraftState {
  original: AgentDraft;
  draft: AgentDraft;
  /** Replace one field of the draft. */
  set: <K extends keyof AgentDraft>(key: K, value: AgentDraft[K]) => void;
  /** Derive the next draft from the current one. */
  update: (recipe: (draft: AgentDraft) => AgentDraft) => void;
  /**
   * A change that takes effect at once (files deleted on disk, cache cleared): applied to the saved
   * state and the draft alike, so it never shows as an unsaved edit.
   */
  apply: (recipe: (agent: AgentDraft) => AgentDraft) => void;
  /** Throw away local edits. */
  discard: () => void;
  /** Accept the draft as the new saved state and return it. */
  commit: () => AgentDraft;
  /**
   * The Core's copy changed (a save answered, or "Reload" after a conflict): it becomes the saved
   * state; edits the user has not saved are kept unless `keepEdits` is false.
   */
  rebase: (agent: AgentView, keepEdits?: boolean) => void;
}

export type DraftStore = StoreApi<DraftState>;

export function createDraftStore(agent: AgentView): DraftStore {
  const initial = toDraft(agent);
  return createStore<DraftState>((set, get) => ({
    original: initial,
    draft: initial,
    set: (key, value) => set((state) => ({ draft: { ...state.draft, [key]: value } })),
    update: (recipe) => set((state) => ({ draft: recipe(state.draft) })),
    apply: (recipe) =>
      set((state) => ({ original: recipe(state.original), draft: recipe(state.draft) })),
    discard: () => set((state) => ({ draft: state.original })),
    commit: () => {
      const { draft } = get();
      set({ original: draft });
      return draft;
    },
    rebase: (agent, keepEdits = true) =>
      set((state) => {
        const original = toDraft(agent);
        if (!keepEdits) return { original, draft: original };
        const edits = Object.fromEntries(
          changedKeys(state).map((key) => [key, state.draft[key]]),
        ) as Partial<AgentDraft>;
        return { original, draft: { ...original, ...edits } };
      }),
  }));
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Keys whose draft value differs from the saved value. */
export function changedKeys(state: Pick<DraftState, 'original' | 'draft'>): (keyof AgentDraft)[] {
  const keys = new Set([...Object.keys(state.original), ...Object.keys(state.draft)]) as Set<
    keyof AgentDraft
  >;
  return [...keys].filter((key) => !same(state.original[key], state.draft[key]));
}

export function isDirty(state: Pick<DraftState, 'original' | 'draft'>): boolean {
  return state.original !== state.draft && changedKeys(state).length > 0;
}

const modelExtras: (keyof AgentDraft)[] = [
  'credentialId',
  'fallbackAllowCrossing',
  'fallbackModelId',
  'temperature',
  'maxOutputTokens',
  'autoCompact',
];

/** Sections that contain at least one unsaved change. */
export function dirtySections(state: Pick<DraftState, 'original' | 'draft'>): Set<EditorSection> {
  const changed = new Set(changedKeys(state));
  const result = new Set<EditorSection>();
  if (
    changed.has('externalMemory') ||
    changed.has('externalKnowledge') ||
    changed.has('externalRuntimeAcks') ||
    changed.has('browserProfile')
  )
    result.add('permissions');
  if (changed.has('limits')) result.add('limits');
  for (const [section, fields] of Object.entries(sectionFields) as [
    EditorSection,
    (keyof AgentDraft)[],
  ][]) {
    const all =
      section === 'knowledge'
        ? [...fields, 'knowledgeAutoInject' as const]
        : section === 'model'
          ? [...fields, ...modelExtras]
          : fields;
    if (all.some((field) => changed.has(field))) result.add(section);
  }
  return result;
}
