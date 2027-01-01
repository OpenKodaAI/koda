import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReasoningEffort } from '@/domain';
import { DataLayerProvider, loadAgentView, useProviderViews, type AgentView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { MoreSettings } from '../create/MoreSettings';
import { HomeSettingsTab } from '../home/HomeSettingsTab';
import { emptyForm, type CreationForm } from '../lib/creation';
import { ModelSection } from '../sections/ModelSection';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore, type DraftStore } from '../store/draft-store';
import { resetAgentWrites } from '../store/agent-writes';

/**
 * The effort control of the three agent editors (M2 exit gate §5.2 "Effort UI"; L04 §5.6, AC 7):
 * the slider shows only the model's levels, `[]` hides it, and a model change that rounds the saved
 * level toasts `effort.adjusted` and keeps the effective level.
 */

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/design-system/primitives', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  toast,
}));

// The rich model menu is the primitives' concern; here a button per model stands in for it.
vi.mock('../common/ModelPicker', () => ({
  ModelPicker: ({
    onChange,
  }: {
    onChange: (next: { providerId: string; modelId: string }) => void;
  }) => {
    const providers = useProviderViews();
    const pick = (modelId: string) => {
      const provider = providers.data?.find((p) => p.models.some((m) => m.id === modelId));
      if (provider) onChange({ providerId: provider.id, modelId });
    };
    return (
      <div>
        {['claude-opus-5-5', 'grok-4.7', 'qwen3-coder:32b'].map((id) => (
          <button key={id} type="button" onClick={() => pick(id)}>
            {`pick ${id}`}
          </button>
        ))}
      </div>
    );
  },
}));

let harness: Harness;
let nova: AgentView;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  toast.mockClear();
  resetAgentWrites();
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  const view = await loadAgentView('nova');
  if (!view) throw new Error('fixture agent missing');
  nova = view;
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

function wrap(children: ReactNode) {
  return render(
    <MemoryRouter>
      <DataLayerProvider layer={harness.layer}>{children}</DataLayerProvider>
    </MemoryRouter>,
  );
}

const slider = () => screen.queryByRole('slider', { name: 'model.effort' });

function expectLevels(count: number, value: ReasoningEffort) {
  const control = slider();
  expect(control).not.toBeNull();
  expect(control).toHaveAttribute('aria-valuemax', String(count - 1));
  expect(control).toHaveAttribute('aria-valuetext', `effort.${value}`);
}

async function pick(modelId: string) {
  fireEvent.click(screen.getByRole('button', { name: `pick ${modelId}` }));
  await flush();
  await flush();
}

describe('ModelSection (agent editor) effort control', () => {
  function show(agent: AgentView): DraftStore {
    const store = createDraftStore(agent);
    wrap(
      <DraftProvider store={store}>
        <ModelSection />
      </DraftProvider>,
    );
    return store;
  }

  it("shows exactly the model's levels and none for a model without reasoning control", async () => {
    const store = show({ ...nova, modelId: 'claude-opus-5-5', effort: 'medium' });
    await flush();
    expectLevels(6, 'medium');
    act(() => store.getState().set('modelId', 'qwen3-coder:32b'));
    await flush();
    expect(slider()).toBeNull();
    expect(screen.getByText('providers:no_reasoning_control')).toBeInTheDocument();
  });

  it('L04 AC 7: a model change that rounds saves the effective level and toasts', async () => {
    const store = show({ ...nova, modelId: 'claude-opus-5-5', effort: 'max' });
    await flush();
    await pick('grok-4.7');
    expect(store.getState().draft).toMatchObject({ modelId: 'grok-4.7', effort: 'high' });
    expect(toast).toHaveBeenCalledTimes(1);
    expectLevels(2, 'high');
  });
});

describe('MoreSettings (create agent) effort control', () => {
  function Harnessed({ initial }: { initial: CreationForm }) {
    const [form, setForm] = useState(initial);
    return (
      <>
        <MoreSettings
          form={form}
          instructions=""
          errors={{}}
          onChange={(changes) => setForm((current) => ({ ...current, ...changes }))}
        />
        <output data-testid="saved">{`${form.modelId}/${form.effort}`}</output>
      </>
    );
  }

  const openModel = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^model\.model/ }));
    await flush();
  };
  const form = (modelId: string, effort: ReasoningEffort): CreationForm => ({
    ...emptyForm(nova.mascot),
    modelId,
    effort,
  });

  it("shows exactly the model's levels and none for a model without reasoning control", async () => {
    wrap(<Harnessed initial={form('claude-opus-5-5', 'low')} />);
    await flush();
    await openModel();
    expectLevels(6, 'low');
    await pick('qwen3-coder:32b');
    expect(slider()).toBeNull();
    expect(screen.getByText('providers:no_reasoning_control')).toBeInTheDocument();
  });

  it('L04 AC 7: a model change that rounds saves the effective level and toasts', async () => {
    wrap(<Harnessed initial={form('claude-opus-5-5', 'max')} />);
    await flush();
    await openModel();
    await pick('grok-4.7');
    expect(screen.getByTestId('saved')).toHaveTextContent('grok-4.7/high');
    expect(toast).toHaveBeenCalledTimes(1);
  });
});

describe('HomeSettingsTab (agent home) effort control', () => {
  it("shows exactly the model's levels and none for a model without reasoning control", async () => {
    const { unmount } = wrap(
      <HomeSettingsTab agent={{ ...nova, modelId: 'claude-opus-5-5', effort: 'high' }} />,
    );
    await flush();
    expectLevels(6, 'high');
    unmount();
    wrap(<HomeSettingsTab agent={{ ...nova, modelId: 'qwen3-coder:32b', effort: 'high' }} />);
    await flush();
    expect(slider()).toBeNull();
    expect(screen.getByText('providers:no_reasoning_control')).toBeInTheDocument();
  });

  it('L04 AC 7: a model change that rounds saves the effective level and toasts', async () => {
    wrap(<HomeSettingsTab agent={{ ...nova, modelId: 'claude-opus-5-5', effort: 'max' }} />);
    await flush();
    await pick('grok-4.7');
    expect(toast).toHaveBeenCalledTimes(1);
    expect(harness.callsTo('agents.update').map((call) => call.input)).toEqual([
      expect.objectContaining({
        patch: expect.objectContaining({
          modelId: expect.stringMatching(/:grok-4\.7$/),
          effort: 'high',
        }),
      }),
    ]);
  });
});
