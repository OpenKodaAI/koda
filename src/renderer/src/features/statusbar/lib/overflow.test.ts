import { planStatusBar, planWidths, type StatusMeasurements } from './overflow';

const measurements: StatusMeasurements = {
  usage: { a: { full: 90, 'no-bar': 60 }, b: { full: 80, 'no-bar': 50 } },
  overflow: 30,
  items: { agents: 80, needsYou: 40, today: 70, branch: 160, system: 30, killSwitch: 30 },
  gap: 4,
};
const full = planWidths(
  { level: 'full', visibleProviders: ['a', 'b'], collapsedProviders: [], hidden: new Set() },
  measurements,
);
const plan = (available: number) => planStatusBar(available, ['a', 'b'], measurements);

describe('status bar overflow plan', () => {
  it('shows everything when each side has room', () => {
    const wide = plan(Math.max(full.left, full.right));
    expect(wide.level).toBe('full');
    expect(wide.hidden.size).toBe(0);
    expect(wide.collapsedProviders).toEqual([]);
  });

  it('gives way only on the side that does not fit', () => {
    const wordy = { ...measurements, items: { ...measurements.items, branch: 400 } };
    const tight = planStatusBar(full.left, ['a', 'b'], wordy);
    expect([...tight.hidden]).toEqual(['branch']);
    expect(tight.level).toBe('full');
  });

  it('drops usage bars, then folds the least constrained provider, then the running agents', () => {
    expect(plan(full.left - 1).level).toBe('no-bar');
    expect(plan(full.left - 1).collapsedProviders).toEqual([]);
    const folded = plan(225);
    expect(folded.visibleProviders).toEqual(['a']);
    expect(folded.collapsedProviders).toEqual(['b']);
    expect(folded.hidden.has('agents')).toBe(false);
    expect(plan(150).hidden.has('agents')).toBe(true);
  });

  it('never hides Needs you, the machine or the kill switch', () => {
    const none = plan(0);
    expect([...none.hidden].sort()).toEqual(['agents', 'branch', 'today']);
    expect(none.visibleProviders).toEqual([]);
    expect(none.collapsedProviders).toEqual(['a', 'b']);
  });
});
