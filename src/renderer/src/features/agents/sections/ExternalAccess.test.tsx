import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { providersFeature, type RuntimePolicy } from '@/features/providers';
import { loadAgentView, type AgentView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { editorLocation } from '../lib/sections';
import { ExternalAccess } from './ExternalAccess';

let harness: Harness;
let agent: AgentView;
let policy: RuntimePolicy;
beforeEach(async () => {
  initI18n({ agents: { en, 'pt-BR': pt }, providers: providersFeature.locales }, 'en');
  harness = createHarness({ target: 'web' });
  setDataLayerForTests(harness.layer);
  const view = await loadAgentView('nova');
  if (!view) throw new Error('No fixture agent');
  agent = {
    ...view,
    permissions: { ...view.permissions, audience: 'only-me' },
    externalMemory: 'off',
    externalKnowledge: false,
    externalRuntimeAcks: [],
  };
  policy = {
    target: { agentId: view.coreId },
    local: true,
    loading: false,
    checking: false,
    unavailable: false,
    reason: undefined,
    caps: undefined,
    refresh: vi.fn(),
    view: {
      agentId: view.coreId,
      runtime: 'codex',
      target: 'local',
      guarantee: 'partial',
      rows: [],
      fullAccess: { ackRequired: false, unenforced: [] },
      external: {
        ackRequired: true,
        unenforced: [{ guardrail: 'scope', level: 'N', noteKey: null }],
      },
    },
  };
});
afterEach(() => {
  setDataLayerForTests(undefined);
  harness.layer.dispose();
  harness.core.dispose();
});
it('L25 AC 38: the audience link reaches permissions and never grants access on navigation', () => {
  const params = new URLSearchParams('dialog=audience');
  expect(editorLocation(params)).toEqual({ section: 'permissions', audience: true });
  expect(editorLocation(new URLSearchParams('section=tools'))).toEqual({
    section: 'tools',
    audience: false,
  });
  const close = vi.fn(),
    patch = vi.fn();
  const current: AgentView = {
    ...agent,
    permissions: { ...agent.permissions, audience: 'anyone' },
    externalRuntimeAcks: [
      { runtime: 'codex', targetKey: 'local', rows: [{ key: 'scope', letter: 'N' }] },
    ],
  };
  const target = (value: AgentView, local: boolean, dirty = false, link = true) => (
    <TooltipProvider>
      <ExternalAccess
        agent={value}
        policy={{ ...policy, local }}
        dirty={dirty}
        patch={patch}
        {...(link ? { onCloseAudience: close } : {})}
      />
    </TooltipProvider>
  );
  const { rerender } = render(target(current, false));
  expect(screen.queryByRole('dialog')).toBeNull();
  rerender(target(current, true, true));
  expect(screen.queryByRole('dialog')).toBeNull();
  rerender(target(agent, true));
  expect(screen.queryByRole('dialog')).toBeNull();
  rerender(target(current, true));
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Cancel'));
  expect(close).toHaveBeenCalledOnce();
  rerender(target(current, true, false, false));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(patch).not.toHaveBeenCalled();
});
it('L10 AC 33: outside scope is reviewed separately from full access, cancel writes nothing, explicit accept writes one patch', () => {
  const patch = vi.fn();
  render(
    <TooltipProvider>
      <ExternalAccess agent={agent} policy={policy} patch={patch} />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole('radio', { name: 'Anyone with the link' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('button', { name: 'Allow anyone' })).toBeDisabled();
  expect(dialog.getByText(/own skills/)).toBeVisible();
  fireEvent.click(dialog.getByText('Cancel'));
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: 'Anyone with the link' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /outside sender could/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Allow knowledge searches' }));
  fireEvent.click(screen.getByText('Allow anyone'));
  expect(patch).toHaveBeenCalledExactlyOnceWith({
    permissions: { ...agent.permissions, audience: 'anyone' },
    externalMemory: 'off',
    externalKnowledge: true,
    externalRuntimeAcks: [
      { runtime: 'codex', targetKey: 'local', rows: [{ key: 'scope', letter: 'N' }] },
    ],
  });
  expect(harness.callsTo('runtimes.acknowledgeFullAccess')).toHaveLength(0);
});
it('L10 AC 33: an already public agent reopens review for a new uncovered model, narrowing remains possible', () => {
  const patch = vi.fn();
  const current = { ...agent, permissions: { ...agent.permissions, audience: 'anyone' as const } };
  render(
    <TooltipProvider>
      <ExternalAccess agent={current} policy={policy} patch={patch} />
    </TooltipProvider>,
  );
  expect(screen.getByRole('dialog')).toBeVisible();
  fireEvent.click(screen.getByText('Cancel'));
  expect(screen.queryByText(/never sees/)).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Only me' }));
  expect(patch).toHaveBeenCalledExactlyOnceWith({ permissions: agent.permissions });
});
it('L10 AC 33: no new outside scope from a device or while changing account', () => {
  const patch = vi.fn();
  const { rerender } = render(
    <TooltipProvider>
      <ExternalAccess agent={agent} policy={{ ...policy, local: false }} patch={patch} />
    </TooltipProvider>,
  );
  expect(screen.getByRole('radio', { name: /^Anyone with the link/ })).toBeDisabled();
  rerender(
    <TooltipProvider>
      <ExternalAccess dirty agent={agent} policy={policy} patch={patch} />
    </TooltipProvider>,
  );
  expect(screen.getByRole('radio', { name: /^Anyone with the link/ })).toBeDisabled();
  expect(patch).not.toHaveBeenCalled();
});
