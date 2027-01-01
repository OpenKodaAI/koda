import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Model } from '@/domain';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { ModelRow } from './ModelRow';

/** A model row of the Models list (L04 §9): a deprecated model carries the badge. */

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

const model = (deprecated: boolean): Model => ({
  id: 'gpt-old',
  providerId: 'openai',
  name: 'GPT Old',
  slug: 'gpt-old',
  contextWindow: 128_000,
  inputPricePerMTok: 1,
  outputPricePerMTok: 4,
  capabilities: [],
  enabled: false,
  tier: 'balanced',
  efforts: [],
  available: true,
  profileSource: 'catalogue',
  kind: 'chat',
  deprecated,
});

async function show(row: Model) {
  render(
    <DataLayerProvider layer={harness.layer}>
      <ul>
        <ModelRow model={row} provider={{ brand: 'openai', status: 'connected', name: 'OpenAI' }} />
      </ul>
    </DataLayerProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
}

describe('ModelRow', () => {
  it('shows the deprecated badge only for a deprecated model', async () => {
    await show(model(true));
    expect(screen.getByText('models.deprecated')).toBeInTheDocument();
  });

  it('shows no badge for a current model', async () => {
    await show(model(false));
    expect(screen.queryByText('models.deprecated')).toBeNull();
  });
});
