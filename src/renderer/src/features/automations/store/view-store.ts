import { create } from 'zustand';
import type { TriggerKind } from '../lib/draft';
import type { TemplateId } from '../lib/templates';

export type AutomationsTab = 'all' | 'scheduled' | 'event' | 'paused';

interface AutomationsViewState {
  tab: AutomationsTab;
  newOpen: boolean;
  /** Template to jump straight into (from the empty state). */
  newTemplate: TemplateId | null;
  /** Trigger to start a blank automation with ("Webhooks" in Integrations). */
  newTrigger: TriggerKind | null;
  setTab: (tab: AutomationsTab) => void;
  setNewOpen: (open: boolean, template?: TemplateId) => void;
  startWith: (trigger: TriggerKind) => void;
}

/** List tab and the "New automation" dialog, reachable from ⌘K. */
export const useAutomationsView = create<AutomationsViewState>()((set) => ({
  tab: 'all',
  newOpen: false,
  newTemplate: null,
  newTrigger: null,
  setTab: (tab) => set({ tab }),
  setNewOpen: (newOpen, template) =>
    set({ newOpen, newTemplate: template ?? null, newTrigger: null }),
  startWith: (newTrigger) => set({ newOpen: true, newTemplate: null, newTrigger }),
}));
