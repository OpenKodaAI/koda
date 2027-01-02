import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EffortSlider } from '@/design-system/primitives';
import type { ReasoningEffort } from '@/domain';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { resolveModelEffort, useModelEfforts } from './effort';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/design-system/primitives', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  toast,
}));

let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  toast.mockClear();
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

const labels = Object.fromEntries(
  ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((level) => [
    level,
    level,
  ]),
) as Record<ReasoningEffort, string>;

function ModelSlider({ modelId }: { modelId: string }) {
  const { levels } = useModelEfforts(modelId);
  if (!levels) return null;
  if (levels.length === 0) return <p>no control</p>;
  return (
    <EffortSlider
      levels={levels}
      value="medium"
      onValueChange={() => undefined}
      labels={labels}
      aria-label="Effort"
    />
  );
}

function show(modelId: string) {
  render(
    <DataLayerProvider layer={harness.layer}>
      <ModelSlider modelId={modelId} />
    </DataLayerProvider>,
  );
}

describe('effort follows the model profile (L04 §5.6)', () => {
  it('renders exactly the levels of the model: five for Claude, none for a local model', async () => {
    show('claude-opus-5-5');
    await flush();
    const slider = screen.getByRole('slider', { name: 'Effort' });
    expect(slider).toHaveAttribute('aria-valuemax', '4');
    expect(slider).toHaveAttribute('aria-valuetext', 'medium');
  });

  it('a model with no reasoning control shows no slider', async () => {
    show('qwen3-coder:32b');
    await flush();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByText('no control')).toBeInTheDocument();
  });

  it('L04 AC 7: switching to a model without max saves the rounded level and toasts effort.adjusted', async () => {
    await expect(resolveModelEffort('grok-4.7', 'max', 'Grok 4.7')).resolves.toBe('high');
    expect(toast).toHaveBeenCalledTimes(1);
    expect(harness.callsTo('providers.resolveEffort').map((call) => call.input)).toEqual([
      expect.objectContaining({
        effort: 'max',
        modelId: expect.stringMatching(/^prv_.+:grok-4\.7$/),
      }),
    ]);
    toast.mockClear();
    await expect(resolveModelEffort('claude-opus-5-5', 'max')).resolves.toBe('max');
    expect(toast).not.toHaveBeenCalled();
    // No reasoning control: the saved level is kept, nothing to say.
    await expect(resolveModelEffort('qwen3-coder:32b', 'high')).resolves.toBe('high');
    expect(toast).not.toHaveBeenCalled();
  });
});
