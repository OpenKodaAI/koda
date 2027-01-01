import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, readQuery } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { PullModelField } from './PullModelField';

/** "Pull a model" on the web mock (L04 §5.7): progress, and a pull the user cancels. */

let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

async function ollamaId(): Promise<string> {
  const rows = await readQuery('providers.list', {});
  const found = rows.find((row) => row.brand === 'ollama');
  if (!found) throw new Error('no ollama row');
  return found.id;
}

async function show() {
  const providerId = await ollamaId();
  render(
    <DataLayerProvider layer={harness.layer}>
      <TooltipProvider delayDuration={0}>
        <PullModelField providerId={providerId} />
      </TooltipProvider>
    </DataLayerProvider>,
  );
  await flush();
}

describe('PullModelField', () => {
  it('L04 §5.7: Cancel stops a running pull through providers.cancelPull and frees the field', async () => {
    await show();
    await user().type(screen.getByRole('textbox', { name: 'local.pull' }), 'qwen3:14b');
    await user().click(screen.getByRole('button', { name: 'local.pullAction' }));
    await flush();
    const cancel = await screen.findByRole('button', { name: 'local.cancelPullLabel' });
    await user().click(cancel);
    await flush();
    expect(harness.callsTo('providers.cancelPull')).toHaveLength(1);
    // The mock's pull steps every 400 ms; the stream sees the cancel at its next step.
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(await screen.findByRole('textbox', { name: 'local.pull' })).toBeInTheDocument();
    // The cancelled model was not added to the connection.
    const models = await readQuery('providers.models', { connectionId: await ollamaId() });
    expect(models.some((model) => model.slug === 'qwen3:14b')).toBe(false);
  });
});
