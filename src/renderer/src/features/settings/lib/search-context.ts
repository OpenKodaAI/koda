import { createContext, useContext } from 'react';
import { settingsIndex } from './settings-index';

export interface SettingsSearch {
  query: string;
  /** Matching row ids, or null when not searching. */
  matches: Set<string> | null;
}

export const SettingsSearchContext = createContext<SettingsSearch>({ query: '', matches: null });

export function useSettingsSearch(): SettingsSearch {
  return useContext(SettingsSearchContext);
}

/** Whether a row is shown under the current search. */
export function isRowVisible(search: SettingsSearch, id: string): boolean {
  return search.matches === null || search.matches.has(id);
}

/** Whether any row of a group is shown under the current search. */
export function isGroupVisible(search: SettingsSearch, group: string): boolean {
  if (search.matches === null) return true;
  return settingsIndex.some((entry) => entry.group === group && search.matches!.has(entry.id));
}
