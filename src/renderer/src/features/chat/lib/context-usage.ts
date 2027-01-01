import type {
  AutoCompactSetting,
  ContextCategory,
  ContextCategoryId,
  ContextUsage,
} from '@/domain';

export type ContextState = 'normal' | 'warning' | 'critical';

export const CONTEXT_WARN_AT = 0.8;
export const CONTEXT_CRITICAL_AT = 0.95;
/** Smallest share of the bar a non-empty segment gets, so tiny categories stay visible. */
export const MIN_SEGMENT_SHARE = 0.008;
/** The auto-compact choices offered in the panel. */
export const autoCompactChoices: AutoCompactSetting[] = ['auto', 0.5, 0.75, 0.9, 'off'];

export function contextState(
  ratio: number,
  warnAt = CONTEXT_WARN_AT,
  criticalAt = CONTEXT_CRITICAL_AT,
): ContextState {
  if (ratio >= criticalAt) return 'critical';
  if (ratio >= warnAt) return 'warning';
  return 'normal';
}

export function usedTokens(usage: ContextUsage): number {
  return usage.categories.reduce((sum, category) => sum + Math.max(0, category.tokens), 0);
}

/** Token count at which older messages get summarised, or `null` when auto-compact is off. */
export function compactThreshold(
  usage: Pick<ContextUsage, 'limitTokens' | 'autoCompactAt' | 'bufferTokens'>,
): number | null {
  const { limitTokens, autoCompactAt, bufferTokens } = usage;
  if (autoCompactAt === 'off') return null;
  if (autoCompactAt === 'auto') return Math.max(0, limitTokens - bufferTokens);
  return Math.round(limitTokens * Math.min(1, Math.max(0, autoCompactAt)));
}

/**
 * Percentages (0–100) with `decimals` places that add up to exactly 100, using the
 * largest-remainder method. All zeros stay zeros.
 */
export function largestRemainder(values: number[], decimals = 1): number[] {
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (total <= 0) return values.map(() => 0);
  const unit = 10 ** decimals;
  const scale = 100 * unit;
  const raw = values.map((value) => (Math.max(0, value) / total) * scale);
  const floors = raw.map(Math.floor);
  let left = scale - floors.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || values[b.index]! - values[a.index]!);
  for (const { index } of order) {
    if (left <= 0) break;
    floors[index]! += 1;
    left -= 1;
  }
  return floors.map((value) => value / unit);
}

/**
 * Bar widths (shares 0–1 that sum to 1) for `values`. Non-zero values smaller than `minShare`
 * are raised to it; the space comes out of the larger ones in proportion to their size.
 */
export function segmentWidths(values: number[], minShare = MIN_SEGMENT_SHARE): number[] {
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (total <= 0) return values.map(() => 0);
  const shares = values.map((value) => Math.max(0, value) / total);
  const small = shares.map((share) => share > 0 && share < minShare);
  const deficit = shares.reduce((sum, share, i) => sum + (small[i] ? minShare - share : 0), 0);
  const largeTotal = shares.reduce((sum, share, i) => sum + (small[i] ? 0 : share), 0);
  if (deficit === 0 || largeTotal <= deficit) return shares;
  return shares.map((share, i) => (small[i] ? minShare : share - deficit * (share / largeTotal)));
}

export interface ContextRow {
  id: ContextCategoryId;
  tokens: number;
  /** Share of the window, 0–100 with one decimal. */
  percent: number;
  items: NonNullable<ContextCategory['items']>;
  count?: number;
}

export type ContextSegmentId = ContextCategoryId | 'buffer' | 'free';

export function isCategoryId(id: ContextSegmentId): id is ContextCategoryId {
  return id !== 'free' && id !== 'buffer';
}

export interface ContextSegment {
  id: ContextSegmentId;
  tokens: number;
  /** Share of the bar, 0–1. */
  width: number;
}

export interface ContextSummary {
  limit: number;
  used: number;
  /** used / limit, clamped to 0–1. */
  ratio: number;
  /** Whole percent for the header: never shows 100 before the window is really full. */
  usedPercent: number;
  state: ContextState;
  compactAt: number | null;
  /** Reserved tail of the window past the compaction point. */
  buffer: number;
  free: number;
  rows: ContextRow[];
  bufferPercent: number;
  freePercent: number;
  segments: ContextSegment[];
}

export function summarizeContext(
  usage: ContextUsage & { usedTokens?: number | null },
): ContextSummary {
  const limit = Math.max(1, usage.limitTokens);
  const categories = usage.categories
    .filter((category) => category.tokens > 0)
    .toSorted((a, b) => b.tokens - a.tokens);
  const used = usage.usedTokens ?? usedTokens(usage);
  const compactAt = compactThreshold(usage);
  const buffer = compactAt === null ? 0 : Math.max(0, limit - Math.max(used, compactAt));
  const free = Math.max(0, limit - used - buffer);
  const ratio = Math.min(1, used / limit);
  const percents = largestRemainder([...categories.map((c) => c.tokens), buffer, free]);
  const widths = segmentWidths([...categories.map((c) => c.tokens), free, buffer]);
  const rawPercent = Math.round(ratio * 100);
  return {
    limit,
    used,
    ratio,
    usedPercent: used < limit ? Math.min(99, rawPercent) : 100,
    state: contextState(ratio),
    compactAt,
    buffer,
    free,
    rows: categories.map((category, index) => ({
      id: category.id,
      tokens: category.tokens,
      percent: percents[index]!,
      items: (category.items ?? []).toSorted((a, b) => b.tokens - a.tokens),
      count: category.count,
    })),
    bufferPercent: percents[categories.length]!,
    freePercent: percents[categories.length + 1]!,
    segments: [
      ...categories.map((category, index) => ({
        id: category.id,
        tokens: category.tokens,
        width: widths[index]!,
      })),
      { id: 'free' as const, tokens: free, width: widths[categories.length]! },
      { id: 'buffer' as const, tokens: buffer, width: widths[categories.length + 1]! },
    ].filter((segment) => segment.width > 0),
  };
}

/** Compact token count: 153, 10K, 224.2K, 1.25M. */
export function formatTokenCount(value: number, locale = 'en'): string {
  const n = Math.max(0, Math.round(value));
  const fmt = (v: number, digits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits, useGrouping: false }).format(v);
  if (n < 1_000) return fmt(n, 0);
  const thousands = Math.round(n / 100) / 10;
  if (thousands < 1_000) return `${fmt(thousands, 1)}K`;
  return `${fmt(Math.round(n / 10_000) / 100, 2)}M`;
}

/** 29.2 → "29.2%" (one decimal, locale aware). */
export function formatPercentShare(percent: number, locale = 'en'): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(percent / 100);
}
