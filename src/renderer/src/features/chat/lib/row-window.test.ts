import { farRows, ROW_MARGIN, slots } from './row-window';

const keys = Array.from({ length: 1_000 }, (_, n) => `row-${String(n)}`);
const heights = new Map(keys.map((key) => [key, 84]));
const none = () => false;

describe('row window (L27 §5.2 B9)', () => {
  it('L27 AC 3: draws the rows around the view and one block for each side, at the same height', () => {
    const view = { top: 50_000, bottom: 50_800 };
    const far = farRows(keys, heights, view, none);
    const rows = keys.map((key) => ({ key }));
    const drawn = slots(rows, far);
    expect(drawn.length).toBeLessThan((2 * ROW_MARGIN + 800) / 100 + 6);
    const height = (all: typeof drawn) =>
      all.reduce((sum, slot) => sum + ('row' in slot ? 84 : slot.height), 0) +
      (all.length - 1) * 16;
    expect(height(drawn)).toBe(height(rows.map((row) => ({ row }))));
    expect(drawn.filter((slot) => 'spacer' in slot)).toHaveLength(2);
  });

  it('keeps a row that has no height yet, and one that is in use', () => {
    const known = new Map(heights);
    known.delete('row-0');
    const far = farRows(keys, known, { top: 50_000, bottom: 50_800 }, (key) => key === 'row-9');
    expect(far.has('row-0')).toBe(false);
    expect(far.has('row-9')).toBe(false);
    expect(far.has('row-1')).toBe(true);
  });
});
