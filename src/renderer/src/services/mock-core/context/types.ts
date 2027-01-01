import type { contextDataMeta } from '@koda/contracts/context-data-meta';
import type { InputOf, OutputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';

export type ContextPath = keyof typeof contextDataMeta;
export type ContextHandlers = {
  [P in ContextPath]?: (input: InputOf<P>, ctx: MockContext) => OutputOf<P> | Promise<OutputOf<P>>;
};
