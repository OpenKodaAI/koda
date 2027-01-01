import { describe, expect, it } from 'vitest';
import { highlightLine } from './highlight';
import { formatCell, moveCell, sheetExtent } from './sheet-format';
import { ZOOM_MAX, ZOOM_MIN, fitZoom, zoomStep } from './zoom';

describe('zoom', () => {
  it('steps between fixed levels and clamps to the range', () => {
    expect(zoomStep(1, 1)).toBe(1.1);
    expect(zoomStep(1, -1)).toBe(0.9);
    expect(zoomStep(0.68, 1)).toBe(0.75);
    expect(zoomStep(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(zoomStep(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
  });

  it('fits content into the space without enlarging it', () => {
    expect(fitZoom(548, 1000)).toBe(0.5);
    expect(fitZoom(2000, 500)).toBe(1);
    expect(fitZoom(0, 500)).toBe(1);
    expect(fitZoom(60, 1000)).toBe(ZOOM_MIN);
  });
});

describe('sheet cells', () => {
  it('formats numbers by column format', () => {
    expect(formatCell(1200, 'currency')).toBe('$1,200');
    expect(formatCell(0.725, 'percent')).toBe('72.5%');
    expect(formatCell(1234.4, 'integer')).toBe('1,234');
    expect(formatCell('Nova', 'currency')).toBe('Nova');
    expect(formatCell(null, undefined)).toBe('');
  });

  it('pads the grid to a minimum size', () => {
    expect(sheetExtent({ name: 'A', rows: [['a', 'b']] })).toEqual({ rows: 40, cols: 12 });
    expect(sheetExtent({ name: 'A', rows: [Array.from({ length: 15 }, () => 1)] }, 1, 1)).toEqual({
      rows: 1,
      cols: 15,
    });
  });

  it('moves the selection with arrows inside the grid', () => {
    const extent = { rows: 3, cols: 3 };
    expect(moveCell({ row: 0, col: 0 }, 'ArrowUp', extent)).toEqual({ row: 0, col: 0 });
    expect(moveCell({ row: 0, col: 0 }, 'ArrowDown', extent)).toEqual({ row: 1, col: 0 });
    expect(moveCell({ row: 2, col: 2 }, 'ArrowRight', extent)).toEqual({ row: 2, col: 2 });
    expect(moveCell({ row: 1, col: 1 }, 'x', extent)).toEqual({ row: 1, col: 1 });
  });
});

describe('code highlight', () => {
  it('keeps the text intact and marks keywords, strings and comments', () => {
    const line = "const plan = 'pro'; // default";
    const tokens = highlightLine(line);
    expect(tokens.map((token) => token.text).join('')).toBe(line);
    expect(tokens.find((token) => token.text === 'const')?.kind).toBe('keyword');
    expect(tokens.find((token) => token.text === "'pro'")?.kind).toBe('string');
    expect(tokens.find((token) => token.text === '// default')?.kind).toBe('comment');
  });
});
