import { createContext, useContext } from 'react';

/**
 * Where the folded groups of a page go: under everything else, as lines that open. `null` until
 * the place is on the page; `undefined` outside a page, where a group stays where it is written.
 */
export const FoldedGroupsContext = createContext<HTMLElement | null | undefined>(undefined);

export const useFoldedGroups = () => useContext(FoldedGroupsContext);

/** The section that a link names, below the first of its page. */
export const LinkedSectionContext = createContext(false);

export const useLinkedSection = () => useContext(LinkedSectionContext);
