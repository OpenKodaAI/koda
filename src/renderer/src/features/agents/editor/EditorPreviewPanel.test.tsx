import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import type { AgentView } from '@/services';
import { useAgentLiveStore } from '@/shared/agents';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore } from '../store/draft-store';
import { EditorPreviewPanel } from './EditorPreviewPanel';

const MASCOT = { seed: 's', shape: 'circle', hue: 'coral', accessory: 'none' } as const;

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');

const base = {
  id: 'nova',
  name: 'Nova',
  role: 'Researcher',
  description: '',
  mascot: MASCOT,
  mood: 'idle',
  providerId: 'anthropic',
  modelId: 'claude-sonnet-5-5',
  effort: 'medium',
  memory: [],
  storage: { usedBytes: 0, limitBytes: null, breakdown: {} },
};
const view = (contextUsage: number | null): AgentView =>
  ({
    ...base,
    contextUsage,
    coreId: 'agt_01JM0CK0000000000000000001',
    rev: 1,
    state: 'active',
    fallbackModelId: null,
    temperature: null,
    maxOutputTokens: null,
    autoCompact: true,
    usageKnown: false,
  }) as unknown as AgentView;

function show(contextUsage: number | null) {
  render(
    <TooltipProvider>
      <DraftProvider store={createDraftStore(view(contextUsage))}>
        <EditorPreviewPanel />
      </DraftProvider>
    </TooltipProvider>,
  );
}

const meter = () => screen.queryByRole('meter', { name: 'Context usage' });

afterEach(() => useAgentLiveStore.getState().reset());

describe('context usage on the editor preview (adv-m3 #1)', () => {
  it('draws no figure and no meter when the Core has no snapshot', () => {
    show(null);
    expect(screen.queryByText('Context usage')).toBeNull();
    expect(screen.queryByText('0%')).toBeNull();
    expect(meter()).toBeNull();
  });

  it('follows the live snapshot of the Core', () => {
    show(null);
    act(() =>
      useAgentLiveStore
        .getState()
        .setLive('nova', { mood: 'idle', workingCount: 0, contextUsage: 0.6 }),
    );
    expect(screen.getByText('Context usage').nextElementSibling).toHaveTextContent('60%');
    expect(meter()).toHaveAttribute('aria-valuenow', '60');
  });

  it('goes back to unknown when the snapshot goes away', () => {
    show(0.3);
    act(() => useAgentLiveStore.getState().setLive('nova', { mood: 'idle', contextUsage: null }));
    expect(screen.queryByText('Context usage')).toBeNull();
    expect(meter()).toBeNull();
  });
});
