import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Model, Provider } from '@/domain';
import { findModel, modelGroups } from './model-options';
import { ModelSelect, type ModelSelectLabels } from './ModelSelect';

function model(id: string, name: string, enabled = true): Model {
  return {
    id,
    providerId: 'p',
    name,
    slug: id,
    contextWindow: 200_000,
    inputPricePerMTok: 3,
    outputPricePerMTok: 15,
    capabilities: [],
    enabled,
    tier: 'balanced',
    efforts: [],
    available: true,
    profileSource: 'catalogue',
    kind: 'chat',
  };
}

function provider(id: string, status: Provider['status'], models: Model[]): Provider {
  return {
    id,
    brand: 'anthropic',
    name: id.toUpperCase(),
    description: '',
    status,
    auth: 'api-key',
    usage: [],
    credentials: [],
    usageState: 'not-applicable',
    enabled: true,
    removable: false,
    maxInFlight: 4,
    maxConcurrentRuns: 4,
    models,
  };
}

const providers = [
  provider('on', 'connected', [model('a', 'Alpha'), model('b', 'Beta', false)]),
  provider('off', 'disconnected', [model('c', 'Gamma')]),
];

const labels: ModelSelectLabels = {
  placeholder: 'Pick',
  search: 'Search',
  empty: 'None',
  context: (tokens) => `${tokens} ctx`,
  price: (input, output) => `${input}/${output}`,
  tier: { flagship: 'Flagship', balanced: 'Balanced', fast: 'Fast', local: 'Local' },
  offline: 'Offline',
};

describe('modelGroups', () => {
  it('offers enabled models of connected providers only', () => {
    const groups = modelGroups(providers, 'a');
    expect(groups.map((g) => g.models.map((m) => m.id))).toEqual([['a']]);
  });

  it('keeps the selected model visible even when offline or disabled', () => {
    expect(modelGroups(providers, 'b')[0]?.models.map((m) => m.id)).toEqual(['a', 'b']);
    const offline = modelGroups(providers, 'c');
    expect(offline[1]).toMatchObject({ offline: true });
    expect(offline[1]?.models.map((m) => m.id)).toEqual(['c']);
  });

  it('finds a model and its provider', () => {
    expect(findModel(providers, 'c')?.provider.id).toBe('off');
    expect(findModel(providers, null)).toBeUndefined();
  });
});

describe('ModelSelect', () => {
  it('shows the current model and picks the inherit option', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ModelSelect
        aria-label="Model"
        providers={providers}
        value="a"
        onValueChange={onChange}
        labels={labels}
        inherit={{ label: "Agent's model" }}
      />,
    );
    const trigger = screen.getByRole('combobox', { name: 'Model' });
    expect(trigger).toHaveTextContent('Alpha');

    await user.click(trigger);
    expect(await screen.findByRole('option', { name: /Alpha/ })).toHaveTextContent('200000 ctx');
    expect(screen.queryByText('Gamma')).toBeNull();
    await user.click(screen.getByRole('option', { name: /Agent's model/ }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
