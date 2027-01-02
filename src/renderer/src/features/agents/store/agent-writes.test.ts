import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentExtras, loadAgentView, type AgentView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { applyAgentEdit, resetAgentWrites, saveAgentEdit, viewChanges } from './agent-writes';
import { changedKeys, createDraftStore } from './draft-store';

let harness: Harness;
let nova: AgentView;

beforeEach(async () => {
  resetAgentWrites();
  harness = createHarness({ target: 'web' });
  setDataLayerForTests(harness.layer);
  const view = await loadAgentView('nova');
  if (!view) throw new Error('fixture agent missing');
  nova = view;
});

afterEach(() => {
  setDataLayerForTests(undefined);
});

const updates = () => harness.callsTo('agents.update').map((call) => call.input);

describe('saving an agent (L30 §5.9 rows 4, 7)', () => {
  it('sends only the changed keys with the rev the edit started from', async () => {
    const store = createDraftStore(nova);
    store.getState().set('role', 'Lead writer');
    store.getState().set('maxOutputTokens', 8_000);
    const saved = await saveAgentEdit(
      store.getState().draft,
      changedKeys(store.getState()),
      nova.rev,
    );
    expect(updates()).toEqual([
      expect.objectContaining({
        id: nova.coreId,
        rev: nova.rev,
        patch: { role: 'Lead writer', maxOutputTokens: 8_000 },
      }),
    ]);
    expect(saved?.rev).toBe(nova.rev + 1);
    expect((await loadAgentView('nova'))?.role).toBe('Lead writer');
  });

  it('rejects with db.conflict when someone else saved first', async () => {
    // Another window saved: the Core's rev moved on.
    harness.core.state.agent(nova.coreId).rev += 1;
    await expect(
      saveAgentEdit({ ...nova, role: 'Stale' }, ['role'], nova.rev),
    ).rejects.toMatchObject({ code: 'db.conflict' });
    expect(harness.notices).toEqual([{ key: 'common.changed_elsewhere' }]);
  });

  it('the editor save bar shows a conflict itself: only one notice, the bar (no toast)', async () => {
    harness.core.state.agent(nova.coreId).rev += 1;
    await expect(
      saveAgentEdit({ ...nova, role: 'Stale' }, ['role'], nova.rev, nova, {
        conflictNotice: false,
      }),
    ).rejects.toMatchObject({ code: 'db.conflict' });
    expect(harness.notices).toEqual([]);
    expect(harness.toasts).toEqual([]);
  });

  it('never mirrors artifact rows into the draft extras', async () => {
    const next = { ...nova, artifacts: nova.artifacts.slice(1) };
    const saved = await applyAgentEdit(nova, next);
    expect(saved).toBeUndefined();
    expect(updates()).toHaveLength(0);
    expect(agentExtras(nova.coreId)).not.toHaveProperty('artifacts');
  });

  it('does not send storage settings when only the usage changed', async () => {
    const next = { ...nova, storage: { ...nova.storage, usedBytes: 1 } };
    expect(viewChanges(nova, next)).toEqual(['storage']);
    await applyAgentEdit(nova, next);
    expect(updates()).toHaveLength(0);
    expect(agentExtras(nova.coreId)).not.toHaveProperty('usage');
  });

  it('chains quick edits so each one uses the rev the previous one got back', async () => {
    await Promise.all([
      applyAgentEdit(nova, { ...nova, effort: 'low' }),
      applyAgentEdit(nova, { ...nova, memoryEnabled: !nova.memoryEnabled }),
    ]);
    expect(updates().map((input) => (input as { rev: number }).rev)).toEqual([
      nova.rev,
      nova.rev + 1,
    ]);
  });
});

it('L10 AC 33: a scope approval and opt-ins travel with the audience in one patch, outside full access', async () => {
  const externalRuntimeAcks: AgentView['externalRuntimeAcks'] = [
    { runtime: 'codex', targetKey: 'local', rows: [{ key: 'scope', letter: 'N' }] },
  ];
  const permissions = { ...nova.permissions, audience: 'anyone' as const };
  const before = {
    ...nova,
    permissions: { ...nova.permissions, audience: 'only-me' as const },
    externalRuntimeAcks: [],
    externalMemory: 'off' as const,
    externalKnowledge: false,
  };
  const next = {
    ...before,
    permissions,
    externalRuntimeAcks,
    externalMemory: 'pinned' as const,
    externalKnowledge: true,
  };
  await applyAgentEdit(before, next);
  expect(updates()).toEqual([
    expect.objectContaining({
      patch: {
        permissions: { ...permissions, externalMemory: 'pinned', externalKnowledge: true },
        externalRuntimeAcks,
      },
    }),
  ]);
});
