import type { NewInboxItem } from '../item-input';
import type { RunSnapshot } from './ports';

/** The body of a failure is the text of its error, never a sentence of the Core (§5.2). */
export const whyFailed = ({ error }: RunSnapshot): Pick<NewInboxItem, 'bodyKey' | 'bodyParams'> =>
  error ? { bodyKey: error.code, ...(error.params ? { bodyParams: error.params } : {}) } : {};
