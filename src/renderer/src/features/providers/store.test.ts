import type { ModelDefaults, Provider } from '@/domain';
import { pickFallback, useProviders } from './store';

const provider = (
  id: string,
  status: Provider['status'],
  modelIds: string[],
  enabled = true,
): Provider => ({
  id,
  brand: 'openai',
  name: id,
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
  models: modelIds.map((modelId, index) => ({
    id: modelId,
    providerId: id,
    name: modelId,
    slug: modelId,
    contextWindow: 1000,
    inputPricePerMTok: 1,
    outputPricePerMTok: 2,
    capabilities: [],
    enabled,
    tier: index === 0 ? 'flagship' : 'fast',
    efforts: [],
    available: true,
    profileSource: 'catalogue',
    kind: 'chat',
  })),
});

const defaults: ModelDefaults = {
  chat: 'a1',
  coding: 'a1',
  fast: 'a2',
  title: 'a2',
  fallback: { modelId: null, enabled: true, allowCrossing: false },
  effort: 'medium',
};

describe('providers store (UI state only, L30 §5.9 row 18)', () => {
  it('suggests a flagship fallback from another provider', () => {
    const providers = [
      provider('a', 'connected', ['a1', 'a2']),
      provider('b', 'connected', ['b1']),
      provider('g', 'disconnected', ['g1'], false),
    ];
    expect(pickFallback(providers, defaults)).toBe('b1');
    expect(pickFallback([provider('a', 'connected', ['a1'])], defaults)).toBe('a1');
  });

  it('holds navigation state and nothing from the Core', () => {
    useProviders.getState().select('b');
    useProviders.getState().setTab('models');
    useProviders.getState().openModel('b1');
    expect(Object.keys(useProviders.getState()).sort()).toEqual([
      'addOpen',
      'authView',
      'drawerModelId',
      'openModel',
      'select',
      'selectedId',
      'setAddOpen',
      'setAuthView',
      'setTab',
      'tab',
    ]);
    expect(useProviders.getState()).toMatchObject({
      selectedId: 'b',
      tab: 'models',
      drawerModelId: 'b1',
    });
  });
});
