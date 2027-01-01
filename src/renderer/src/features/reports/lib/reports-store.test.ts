import { useReportsStore } from './reports-store';

const initial = useReportsStore.getState();
afterEach(() => useReportsStore.setState(initial, true));

describe('the Reports store (L30 §5.9 row 19)', () => {
  it('holds only what the screen shows, nothing the Core answers', () => {
    const values = Object.entries(useReportsStore.getState()).filter(
      ([, value]) => typeof value !== 'function',
    );
    expect(Object.fromEntries(values)).toEqual({
      range: '30d',
      filters: {},
      metric: 'tokens',
      budgetDialogOpen: false,
    });
  });

  it('sets, replaces and clears filters', () => {
    const store = useReportsStore.getState();
    store.setFilter('modelId', 'prv_1:gpt');
    store.setFilter('projectId', 'none');
    expect(useReportsStore.getState().filters).toEqual({ modelId: 'prv_1:gpt', projectId: 'none' });
    store.setFilter('modelId', undefined);
    expect(useReportsStore.getState().filters).toEqual({ projectId: 'none' });
    store.clearFilters();
    expect(useReportsStore.getState().filters).toEqual({});
  });

  it('remembers the range, the metric and the kind of money', () => {
    const store = useReportsStore.getState();
    store.setRange('7d');
    store.setMetric('equivalent');
    store.setBasis('billed');
    expect(useReportsStore.getState()).toMatchObject({
      range: '7d',
      metric: 'equivalent',
      basis: 'billed',
    });
  });
});
