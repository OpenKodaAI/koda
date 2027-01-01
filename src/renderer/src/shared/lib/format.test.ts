import {
  formatAmount,
  formatBytes,
  formatCost,
  formatCostTick,
  formatDuration,
  formatNumber,
  formatTokens,
  parseAmount,
} from './format';

describe('format', () => {
  it('compacts token counts', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(1799)).toBe('1.8k');
    expect(formatTokens(2_400_000)).toBe('2.4M');
    expect(formatTokens(200_000)).toBe('200k');
    expect(formatTokens(1_000_000)).toBe('1M');
  });

  it('uses the locale decimal separator for token counts', () => {
    expect(formatTokens(15_600, 'pt-BR')).toBe('15,6k');
    expect(formatTokens(2_400_000, 'pt-BR')).toBe('2,4M');
    expect(formatTokens(128_000, 'pt-BR')).toBe('128k');
    expect(formatTokens(1_240_000, 'en')).toBe('1.2M');
  });

  it('formats durations with at most two units', () => {
    expect(formatDuration(38)).toBe('38s');
    expect(formatDuration(95)).toBe('1m 35s');
    expect(formatDuration(2 * 3600 + 48 * 60)).toBe('2h 48m');
    expect(formatDuration(4 * 86_400 + 6 * 3600)).toBe('4d 6h');
  });

  it('rounds spend to cents, with a third decimal only below one cent', () => {
    expect(formatCost(0.184)).toBe('$0.18');
    expect(formatCost(0.21)).toBe('$0.21');
    expect(formatCost(12)).toBe('$12.00');
    expect(formatCost(0.004)).toBe('$0.004');
  });

  it('drops the cents from whole amounts on chart axes', () => {
    expect(formatCostTick(50)).toBe('$50');
    expect(formatCostTick(0)).toBe('$0');
    expect(formatCostTick(0.5)).toBe('$0.50');
    expect(formatCostTick(1500)).toBe('$1,500');
  });

  it('formats bytes', () => {
    expect(formatBytes(1.2 * 1024 ** 3)).toBe('1.2 GB');
  });
});

it('groups the digits of a number as the language does', () => {
  expect(formatNumber(1_234_567.5, 'en')).toBe('1,234,567.5');
  expect(formatNumber(1_234_567.5, 'pt-BR')).toBe('1.234.567,5');
});

describe('an amount that a person types', () => {
  it.each([
    ['1500', 'en', 1_500],
    ['1,500.50', 'en', 1_500.5],
    ['25.', 'en', 25],
    ['1500,50', 'pt-BR', 1_500.5],
    ['1.500,50', 'pt-BR', 1_500.5],
    ['1.500', 'pt-BR', 1_500],
  ])('reads %s in %s', (text, locale, amount) => {
    expect(parseAmount(text, locale)).toBe(amount);
    expect(parseAmount(formatAmount(amount, locale), locale)).toBe(amount);
  });

  it.each([
    ['', 'en'],
    ['1500,50', 'en'],
    ['25.5', 'pt-BR'],
    ['1.2.3', 'en'],
    ['-5', 'en'],
    ['1e9', 'en'],
  ])('refuses %s in %s instead of guessing', (text, locale) => {
    expect(parseAmount(text, locale)).toBeNaN();
  });
});
