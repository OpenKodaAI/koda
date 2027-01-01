import { fail, optionalKey, result, str } from '../kernel';
import type { MockHandlers } from './types';

export const fixtureHandlers: MockHandlers = {
  'test.fakeModel.load': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'test.fakeModel.load', () => {
      const scripts = ctx.state.scripts;
      if (!scripts) fail('rpc.not_found');
      return result(scripts.load(str(input, 'connectionId'), input.script), ctx.kernel.head);
    }),
  'test.fakeModel.calls': (input, ctx) => ({
    calls: ctx.state.scripts?.calls(str(input, 'connectionId')) ?? [],
  }),
  'test.crash': (input, ctx) => {
    if (input.process !== 'core') fail('rpc.invalid_input');
    ctx.sim.dispose();
    ctx.state.crashed = true;
    return result({ ok: true }, ctx.kernel.head);
  },
};
