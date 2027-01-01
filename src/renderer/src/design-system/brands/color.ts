import type { ProviderBrand } from '@/domain';
import { isChromatic } from './chromatic';
import { integrationMarks } from './marks';
import { modelMarks, providerChartHex, providerMarks, type BrandMark } from './shell-marks';
import type { IntegrationBrand, ModelFamily } from './labels';

export function markOf(brand: string): BrandMark | undefined {
  return (
    providerMarks[brand as ProviderBrand] ??
    modelMarks[brand as ModelFamily] ??
    integrationMarks[brand as IntegrationBrand]
  );
}

/**
 * Brand colour (hex) for chart series, legends and large catalog tiles. Accepts a provider,
 * model family or integration key. Returns `undefined` for monochrome brands (OpenAI, xAI,
 * Ollama, GitHub…) and unknown keys: use the chart palette for those.
 */
export function brandColor(brand: ProviderBrand | ModelFamily | IntegrationBrand | (string & {})) {
  const chart = providerChartHex[brand as ProviderBrand];
  if (chart) return chart;
  const mark = markOf(brand);
  const value = mark?.kind === 'logo' ? mark.hex : undefined;
  return isChromatic(value) ? value : undefined;
}
