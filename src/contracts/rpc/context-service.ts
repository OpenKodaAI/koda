import type { contextDataMeta } from '../context-data-meta';
import type { KodaContract } from './index';
import type { Principal } from '../principal';
import type * as z from 'zod';

export interface ContextCaller {
  principal: Principal;
  clientId: string;
}
type Paths = keyof typeof contextDataMeta;
type Namespace = Paths extends infer P ? (P extends `${infer N}.${string}` ? N : never) : never;
type Procedure<C> = C extends {
  readonly '~orpc': {
    inputSchema?: infer I extends z.ZodType;
    outputSchema?: infer O extends z.ZodType;
  };
}
  ? (input: z.output<I>, caller: ContextCaller) => z.input<O> | Promise<z.input<O>>
  : never;
export type ContextService<N extends Namespace> = {
  [K in keyof KodaContract[N] & string as `${N}.${K}` extends Paths ? K : never]: Procedure<
    KodaContract[N][K]
  >;
};

export type ContextServices = { [N in Namespace]?: ContextService<N> };
