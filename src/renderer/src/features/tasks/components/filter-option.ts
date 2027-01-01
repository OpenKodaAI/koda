import type { ReactNode } from 'react';

/** One value of a filter, as its menu and its chip show it. */
export interface FilterOption {
  value: string;
  label: string;
  icon?: ReactNode;
}
