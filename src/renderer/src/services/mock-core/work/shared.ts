import type { workMeta } from '@koda/contracts/work-meta';
import type { CommandValue, CommandPath, InputOf, OutputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { optionalKey, result } from '../kernel';

type Path = keyof typeof workMeta;
export type WorkHandlers = {
  [P in Path]?: (input: InputOf<P>, ctx: MockContext) => OutputOf<P> | Promise<OutputOf<P>>;
};

/** A command of the mock: applied once per key, answered with its value and the feed position. */
export function command<P extends Path & CommandPath>(
  path: P,
  run: (input: InputOf<P>, ctx: MockContext) => CommandValue<P>,
) {
  return (input: InputOf<P>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input as Record<string, unknown>), path, () => {
      const value = run(input, ctx);
      return result(value, ctx.kernel.head) as OutputOf<P>;
    });
}
