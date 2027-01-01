import { useTabs } from './tabs-store';

describe('tabs store', () => {
  beforeEach(() => {
    useTabs.setState({ tabs: [{ id: 'tab-0', path: '/', title: '' }], activeId: 'tab-0' });
  });

  it('reuses a tab that already shows the path', () => {
    const first = useTabs.getState().open('/tasks');
    useTabs.getState().activate('tab-0');
    const second = useTabs.getState().open('/tasks');
    expect(second).toBe(first);
    expect(useTabs.getState().tabs).toHaveLength(2);
  });

  it('never closes the last tab', () => {
    expect(useTabs.getState().close('tab-0')).toBeUndefined();
    expect(useTabs.getState().tabs).toHaveLength(1);
  });

  it('activates the neighbour when the active tab closes', () => {
    const id = useTabs.getState().open('/tasks');
    expect(useTabs.getState().close(id)).toBe('/');
    expect(useTabs.getState().activeId).toBe('tab-0');
  });

  it('clears the title when the active tab navigates elsewhere', () => {
    useTabs.getState().describe('/', { title: 'Home' });
    useTabs.getState().syncActive('/reports');
    expect(useTabs.getState().tabs[0]).toMatchObject({ path: '/reports', title: '' });
  });
});
