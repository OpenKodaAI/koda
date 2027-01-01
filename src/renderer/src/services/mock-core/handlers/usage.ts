import type { MockHandlers } from './types';

/** `usage.today` (L21 §3): the scripted transport's token counts and split charges. */
export const usageHandlers: MockHandlers = {
  'usage.today': (_input, ctx) => ctx.sim.usage.today(),
};
