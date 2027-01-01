import { createContext } from 'react';

/** Where the items are drawn: side by side in the bar, or as rows that open in place. */
export type StatusLayout = 'bar' | 'rows';

export const StatusLayoutContext = createContext<StatusLayout>('bar');
