import {
  chipsAt,
  displayRatio,
  knownLimits,
  observedAt,
  usageTone,
  worstTone,
  type UsageLimits,
} from './usage';

const NOW = Date.parse('2026-07-20T12:00:00.000Z');
const iso = (seconds: number) => new Date(NOW + seconds * 1_000).toISOString();
type Window = UsageLimits['windows'][number];
const limit = (id: string, used: number | null, reset: number | null = 3_600): Window => ({
  id,
  label: id,
  used,
  resetsAt: reset === null ? null : iso(reset),
  observedAt: iso(-60),
});
const chip = (id: string, windows: Window[], state: UsageLimits['state'] = 'reported') =>
  ({ providerId: `prv_${id}`, brand: 'anthropic', name: id, state, windows }) as UsageLimits;

describe('usage tone', () => {
  it('turns warning at 80% and danger at 95%', () => {
    expect([0.79, 0.8, 0.949, 0.95, 1].map(usageTone)).toEqual([
      'neutral',
      'warning',
      'warning',
      'danger',
      'danger',
    ]);
  });
  it('picks the loudest tone', () => {
    expect(worstTone([])).toBe('neutral');
    expect(worstTone(['neutral', 'danger', 'warning'])).toBe('danger');
  });
  it('shows used or remaining', () => {
    expect(displayRatio(0.42, 'used')).toBe(0.42);
    expect(displayRatio(0.42, 'remaining')).toBeCloseTo(0.58);
    expect(displayRatio(1.2, 'remaining')).toBe(0);
  });
});

describe('the chips of status.watch (L22 §5.5)', () => {
  it('puts the most constrained first and what nobody reports last', () => {
    const chips = chipsAt(
      [
        chip('silent', [], 'unknown'),
        chip('low', [limit('w', 0.2)]),
        chip('high', [limit('w', 0.7)]),
      ],
      NOW,
    );
    expect(chips.map((row) => row.name)).toEqual(['high', 'low', 'silent']);
  });

  it('keeps a window without a reset time and leaves out one without a figure', () => {
    const windows = [limit('a', 0.4), limit('credits', 0.9, null), limit('b', null)];
    expect(knownLimits({ windows }).map((row) => row.id)).toEqual(['credits', 'a']);
  });

  it('makes a window past its reset unknown, never 0% used', () => {
    const [before] = chipsAt([chip('p', [limit('w', 0.5, 5)])], NOW);
    expect(before?.windows[0]?.used).toBe(0.5);
    const [after] = chipsAt([chip('p', [limit('w', 0.5, 5)])], NOW + 6_000);
    expect(after).toMatchObject({ state: 'unknown', windows: [{ used: null, resetsAt: null }] });
  });

  it('changes nothing but the reset with time', () => {
    const chips = [chip('p', [limit('w', 0.5)], 'stale')];
    expect(chipsAt(chips, NOW + 1_000)).toEqual(chips);
  });

  it('dates a stale chip by its oldest figure', () => {
    const windows = [limit('a', 0.4), { ...limit('b', 0.1), observedAt: iso(-900) }];
    expect(observedAt({ windows })).toBe(iso(-900));
    expect(observedAt({ windows: [] })).toBeNull();
  });
});
