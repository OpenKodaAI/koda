import type { ProviderUsageRow } from '@/services';
import { brandColor } from '@/design-system/brands';
import { chartSeries } from '@/design-system/tokens';

/** Palette order for monochrome brands, skipping hues close to common brand colours. */
const FALLBACK = [0, 3, 5, 1, 2, 4] as const;

/**
 * One colour per provider: its brand colour when it has a chromatic one (Anthropic, Google…),
 * otherwise the next unused chart colour, so monochrome brands (OpenAI, xAI, Ollama) still differ.
 */
export function providerColors(
  rows: Pick<ProviderUsageRow, 'id' | 'brand'>[],
): Map<string, string> {
  const colors = new Map<string, string>();
  let next = 0;
  for (const row of rows) {
    const brand = row.brand && brandColor(row.brand);
    if (brand) {
      colors.set(row.id, brand);
      continue;
    }
    colors.set(row.id, chartSeries[FALLBACK[next % FALLBACK.length]!]);
    next++;
  }
  return colors;
}
