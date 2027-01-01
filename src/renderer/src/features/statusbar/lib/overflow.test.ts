import { planStatusBar, planWidth, type StatusMeasurements } from './overflow';

const measurements: StatusMeasurements = {
  usage: {
    a: { full: 200, 'no-bar': 170, 'no-label': 90 },
    b: { full: 180, 'no-bar': 150, 'no-label': 80 },
  },
  overflow: 30,
  items: {
    agents: 80,
    needsYou: 40,
    today: 120,
    branch: 160,
    terminals: 40,
    ports: 40,
    memory: 60,
    hosts: 70,
    sync: 30,
    notifications: 30,
  },
  gap: 4,
  spacer: 16,
};

const full = planWidth(
  { level: 'full', visibleProviders: ['a', 'b'], collapsedProviders: [], hidden: new Set() },
  measurements,
);

describe('status bar overflow plan', () => {
  it('shows everything when there is room', () => {
    const plan = planStatusBar(full, ['a', 'b'], measurements);
    expect(plan.level).toBe('full');
    expect(plan.hidden.size).toBe(0);
    expect(plan.collapsedProviders).toEqual([]);
  });

  it('hides right-side items from right to left first', () => {
    const plan = planStatusBar(full - 30, ['a', 'b'], measurements);
    expect([...plan.hidden]).toEqual(['notifications']);
    const tighter = planStatusBar(full - 100, ['a', 'b'], measurements);
    expect([...tighter.hidden]).toEqual(['notifications', 'sync', 'hosts']);
    expect(tighter.level).toBe('full');
  });

  it('drops usage bars, then labels, before folding providers', () => {
    const noBar = planStatusBar(full - 320, ['a', 'b'], measurements);
    expect(noBar.level).toBe('no-bar');
    expect(noBar.hidden.has('branch')).toBe(false);
    const noLabel = planStatusBar(full - 600, ['a', 'b'], measurements);
    expect(noLabel.level).toBe('no-label');
    expect(noLabel.visibleProviders).toEqual(['a', 'b']);
  });

  it('folds the least constrained provider first and keeps Today and Needs you longest', () => {
    const plan = planStatusBar(330, ['a', 'b'], measurements);
    expect(plan.visibleProviders).toEqual(['a']);
    expect(plan.collapsedProviders).toEqual(['b']);
    expect(plan.hidden.has('today')).toBe(false);
    expect(plan.hidden.has('agents')).toBe(true);
  });

  it('never hides Needs you', () => {
    const plan = planStatusBar(0, ['a', 'b'], measurements);
    expect(plan.hidden.has('needsYou')).toBe(false);
    expect(plan.hidden.has('today')).toBe(true);
    expect(plan.visibleProviders).toEqual([]);
    expect(plan.collapsedProviders).toEqual(['a', 'b']);
  });
});
