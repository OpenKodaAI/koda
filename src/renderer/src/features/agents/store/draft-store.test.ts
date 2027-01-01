import { beforeAll, describe, expect, it } from 'vitest';
import { loadAgentViews, type AgentView } from '@/services';
import { changedKeys, createDraftStore, dirtySections, isDirty } from './draft-store';

let nova: AgentView;
beforeAll(async () => {
  const agents = await loadAgentViews();
  nova = agents.find((agent) => agent.id === 'nova')!;
});

describe('draft store', () => {
  it('starts clean', () => {
    const store = createDraftStore(nova);
    expect(isDirty(store.getState())).toBe(false);
    expect(dirtySections(store.getState()).size).toBe(0);
  });

  it('tracks changed fields and the sections they belong to', () => {
    const store = createDraftStore(nova);
    store.getState().set('name', 'Nova 2');
    store.getState().set('temperature', 0.2);
    expect(isDirty(store.getState())).toBe(true);
    expect(changedKeys(store.getState()).sort()).toEqual(['name', 'temperature']);
    expect([...dirtySections(store.getState())].sort()).toEqual(['identity', 'model']);
  });

  it('is clean again when an edit is reverted by hand', () => {
    const store = createDraftStore(nova);
    store.getState().set('effort', 'low');
    store.getState().set('effort', nova.effort);
    expect(isDirty(store.getState())).toBe(false);
  });

  it('compares nested values structurally', () => {
    const store = createDraftStore(nova);
    store.getState().update((draft) => ({ ...draft, permissions: { ...draft.permissions } }));
    expect(isDirty(store.getState())).toBe(false);
    store.getState().update((draft) => ({
      ...draft,
      permissions: { ...draft.permissions, canPublish: true },
    }));
    expect([...dirtySections(store.getState())]).toEqual(['permissions']);
  });

  it('discard restores the saved state; commit makes the draft the new baseline', () => {
    const store = createDraftStore(nova);
    store.getState().set('role', 'Lead');
    store.getState().discard();
    expect(store.getState().draft.role).toBe(nova.role);

    store.getState().set('role', 'Lead');
    const saved = store.getState().commit();
    expect(saved.role).toBe('Lead');
    expect(isDirty(store.getState())).toBe(false);
    store.getState().discard();
    expect(store.getState().draft.role).toBe('Lead');
  });
});

describe('draft store, immediate changes and the Core', () => {
  it('applies immediate changes to both the saved state and the draft', () => {
    const store = createDraftStore(nova);
    store.getState().set('name', 'Nova 2');
    store.getState().apply((agent) => ({ ...agent, memoryEnabled: !agent.memoryEnabled }));
    const state = store.getState();
    expect(state.original.memoryEnabled).toBe(!nova.memoryEnabled);
    expect(state.draft.memoryEnabled).toBe(!nova.memoryEnabled);
    expect(changedKeys(state)).toEqual(['name']);
  });

  it('fills the sliders for values the agent leaves to the provider and model', () => {
    const store = createDraftStore({ ...nova, temperature: null, maxOutputTokens: null });
    expect(store.getState().draft.temperature).toBe(0.7);
    expect(store.getState().draft.maxOutputTokens).toBe(16_000);
    expect(isDirty(store.getState())).toBe(false);
  });

  it('rebases on a newer copy from the Core, keeping or dropping unsaved edits', () => {
    const store = createDraftStore(nova);
    store.getState().set('role', 'Lead');
    store.getState().rebase({ ...nova, rev: nova.rev + 1, description: 'Elsewhere' });
    expect(store.getState().original.rev).toBe(nova.rev + 1);
    expect(store.getState().draft.description).toBe('Elsewhere');
    expect(changedKeys(store.getState())).toEqual(['role']);
    store.getState().rebase({ ...nova, rev: nova.rev + 2 }, false);
    expect(isDirty(store.getState())).toBe(false);
    expect(store.getState().draft.role).toBe(nova.role);
  });
});
