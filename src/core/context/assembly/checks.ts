import type { ContextCategoryId } from '@koda/contracts/entities/context';
import { KodaError } from '../../kernel';

/**
 * The hard checks of L07 §6 at M3 (R105: no compaction, so nothing can shrink the input):
 * sections 1–9 above 60 % of the window fail `context.prefix_too_large` naming the three largest
 * categories; a request above the window fails `context.window_exceeded` before the provider is
 * called (AC 9); a single message above 50 % of the window is refused on send (AC 26).
 */

export const PREFIX_MAX_SHARE = 0.6;
export const MESSAGE_MAX_SHARE = 0.5;

export function checkFits(input: {
  limitTokens: number;
  prefixTokens: number;
  prefixCategories: Readonly<Partial<Record<ContextCategoryId, number>>>;
  totalTokens: number;
}): void {
  const { limitTokens } = input;
  if (input.prefixTokens > PREFIX_MAX_SHARE * limitTokens) {
    const largest = (Object.entries(input.prefixCategories) as [ContextCategoryId, number][])
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id]) => id);
    throw new KodaError('context.prefix_too_large', {
      params: {
        categories: largest.join(','),
        tokens: input.prefixTokens,
        limit: limitTokens,
      },
    });
  }
  if (input.totalTokens > limitTokens) {
    throw new KodaError('context.window_exceeded', {
      params: { tokens: input.totalTokens, limit: limitTokens },
    });
  }
}

export function checkMessage(input: { tokens: number; limitTokens: number }): void {
  if (input.tokens > MESSAGE_MAX_SHARE * input.limitTokens) {
    throw new KodaError('context.message_too_large', {
      params: { tokens: input.tokens, limit: input.limitTokens },
    });
  }
}
