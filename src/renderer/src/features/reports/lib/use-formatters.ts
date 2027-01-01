import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatCost,
  formatCostTick,
  formatMoney,
  formatPercent,
  formatTokens,
} from '@/shared/lib/format';
import type { Usage } from '@/services';
import type { UsageMetric } from './report-utils';

type Priced = Pick<Usage, 'unpricedRequests'>;

/** Locale-bound number formatters for the reports screens (all backed by shared/lib/format). */
export function useFormatters() {
  const { i18n } = useTranslation();
  const locale = i18n.language;
  return useMemo(() => {
    const tokens = (value: number) => formatTokens(value, locale);
    const cost = (usd: number | null) => formatMoney(usd, {}, locale);
    const money = (usd: number | null, row: Priced) =>
      formatMoney(usd, { partial: row.unpricedRequests > 0 }, locale);
    /** Marks an estimate; "at least" and "unknown" already say that it is not exact. */
    const about = (text: string) => (/^[≥—]/.test(text) ? text : `≈ ${text}`);
    return {
      locale,
      /** "$" in English, "US$" in Portuguese: the prefix for money inputs. */
      currency:
        new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' })
          .formatToParts(0)
          .find((part) => part.type === 'currency')?.value ?? '$',
      /** "—" when the amount is unknown. */
      cost,
      metric: (metric: UsageMetric) =>
        metric === 'billed' || metric === 'equivalent' ? cost : tokens,
      /** An amount of a usage row: "—" when unknown, `≥` when some of its calls have no price. */
      money,
      about,
      /** What one piece of work cost: billed, or at the API price when a subscription did it. */
      usageCost: (row: Priced & Pick<Usage, 'billedUsd' | 'equivalentUsd'>) =>
        row.billedUsd === 0 && row.equivalentUsd !== 0
          ? about(money(row.equivalentUsd, row))
          : money(row.billedUsd, row),
      /** Chart axis labels: "$50" rather than "$50.00". */
      costTick: (usd: number) => formatCostTick(usd, locale),
      /** Whole-dollar amounts such as budget limits and presets ("$1,000"). */
      wholeCost: (usd: number) => formatCost(Math.round(usd), locale).replace(/[.,]00(?=\D*$)/, ''),
      tokens,
      percent: (ratio: number) => formatPercent(ratio),
      /** Requests and other counts: compact like tokens ("18.2k"). */
      count: tokens,
    };
  }, [locale]);
}
