import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Model } from '@/domain';
import { modelRuntime } from './runtime';
import { formatCost, formatTokens } from '@/shared/lib/format';

/**
 * Labels for the design-system `ModelSelect` (structurally its `ModelSelectLabels`;
 * shared code cannot import the design system). One copy for the whole app.
 */
export interface ModelLabels {
  placeholder: string;
  search: string;
  empty: string;
  context: (tokens: number) => string;
  price: (input: number | null, output: number | null) => string;
  tier: Record<Model['tier'], string>;
  offline: string;
  runtime: (model: Model) => string;
}

/** Translated `ModelSelect` labels; free local models read "free". */
export function useModelSelectLabels(): ModelLabels {
  const { t, i18n } = useTranslation('common');
  const locale = i18n.language;
  return useMemo(
    () => ({
      placeholder: t('model.placeholder'),
      search: t('model.search'),
      empty: t('model.empty'),
      context: (tokens: number) => t('model.context', { tokens: formatTokens(tokens, locale) }),
      price: (input: number | null, output: number | null) =>
        input === null || output === null
          ? t('model.priceUnknown')
          : input === 0 && output === 0
            ? t('model.free')
            : t('model.price', {
                input: formatCost(input, locale),
                output: formatCost(output, locale),
              }),
      tier: {
        flagship: t('model.tier.flagship'),
        balanced: t('model.tier.balanced'),
        fast: t('model.tier.fast'),
        local: t('model.tier.local'),
      },
      offline: t('model.offline'),
      runtime: (model: Model) => {
        const runtime = modelRuntime(model);
        return runtime && runtime !== 'native'
          ? t('providers:runtime.via', { name: t('providers:runtime.name.' + runtime) })
          : '';
      },
    }),
    [t, locale],
  );
}
