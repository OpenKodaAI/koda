import { create } from 'zustand';
import type { MoneyBasis, ReportFilters, ReportRange, UsageMetric } from './report-utils';

interface ReportsState {
  range: ReportRange;
  /** Ids of the Core. */
  filters: ReportFilters;
  metric: UsageMetric;
  /** The kind of money in the cost charts, once the reader chose one. */
  basis?: MoneyBasis;
  budgetDialogOpen: boolean;
  setBudgetDialogOpen: (open: boolean) => void;
  setRange: (range: ReportRange) => void;
  setFilter: <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) => void;
  clearFilters: () => void;
  setMetric: (metric: UsageMetric) => void;
  setBasis: (basis: MoneyBasis) => void;
}

/**
 * View state of the Reports page (L30 §5.9 row 19); survives navigating away and back. The budget
 * and the alert rules live in the Core.
 */
export const useReportsStore = create<ReportsState>((set) => ({
  range: '30d',
  filters: {},
  metric: 'tokens',
  budgetDialogOpen: false,
  setBudgetDialogOpen: (budgetDialogOpen) => set({ budgetDialogOpen }),
  setRange: (range) => set({ range }),
  setFilter: (key, value) =>
    set((state) => {
      const filters = { ...state.filters };
      if (value === undefined) delete filters[key];
      else filters[key] = value;
      return { filters };
    }),
  clearFilters: () => set({ filters: {} }),
  setMetric: (metric) => set({ metric }),
  setBasis: (basis) => set({ basis }),
}));
