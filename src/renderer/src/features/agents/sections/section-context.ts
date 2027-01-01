import { createContext, useContext } from 'react';

/** True for a section that has its page to itself: its title is the title of the page. */
export const AloneContext = createContext(false);

export const useAlone = () => useContext(AloneContext);
