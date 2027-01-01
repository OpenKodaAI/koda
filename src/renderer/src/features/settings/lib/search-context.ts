import { createContext, useContext } from 'react';
import { settingsIndex } from './settings-index';

export interface SettingsSearch {
  query: string;
  /** Matching row ids, or null when not searching. */
  matches: Set<string> | null;
  /** Rows that this device does not have. */
  absent?: ReadonlySet<string>;
}

export const SettingsSearchContext = createContext<SettingsSearch>({ query: '', matches: null });

export function useSettingsSearch(): SettingsSearch {
  return useContext(SettingsSearchContext);
}

/** Whether a row is shown under the current search. */
export function isRowVisible(search: SettingsSearch, id: string): boolean {
  if (search.absent?.has(id)) return false;
  return search.matches === null || search.matches.has(id);
}

/** Whether any row of a group is shown under the current search. */
export function isGroupVisible(search: SettingsSearch, group: string): boolean {
  const entries = settingsIndex.filter((entry) => entry.group === group);
  if (search.matches === null && entries.length === 0) return true;
  return entries.some((entry) => isRowVisible(search, entry.id));
}
