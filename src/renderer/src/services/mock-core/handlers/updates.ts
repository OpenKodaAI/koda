import { KodaError } from '@koda/contracts/errors';
import type { UpdateState } from '@koda/contracts/views/release';
import { fail, optionalKey, result } from '../kernel';
import { StreamQueue } from '../simulator/stream-queue';
import type { MockContext, MockHandlers } from './types';

async function* status(ctx: MockContext) {
  const queue = new StreamQueue<UpdateState>(ctx.kernel.timers, ctx.signal);
  const { updates } = ctx.state;
  const off = updates.watch((state) => queue.push(state));
  let cursor = 0;
  try {
    yield { type: 'snapshot', value: updates.current, cursor };
    for (;;) {
      const items = await queue.next(0);
      if (items === undefined) return;
      cursor += items.length;
      if (items.length > 0) yield { type: 'items', items, cursor };
      else yield { type: 'heartbeat', at: ctx.kernel.iso() };
    }
  } finally {
    off();
  }
}

/** `updates.*` (L29 §3). A browser installs nothing and has no dialog of the system. */
export const updateHandlers: MockHandlers = {
  'updates.status': (_input, ctx) => status(ctx),
  'updates.check': async (input, { state, kernel }) =>
    result(await state.updates.check(input.installAnyway === true), kernel.head),
  'updates.download': (_input, { state, kernel }) => result(state.updates.download(), kernel.head),
  'updates.install': (input, ctx) => {
    const { state } = ctx.state.updates.current;
    if (state !== 'ready') fail(state === 'off' ? 'update.off' : 'update.not_ready');
    const count = ctx.sim.runs.active().filter((run) => run.state === 'running').length;
    if (count > 0 && input.force !== true)
      throw new KodaError('app.runs_active', { params: { count } });
    return fail('core.no_host', 'updates.install');
  },
  'updates.openDownloadPage': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'updates.openDownloadPage', () => {
      if (ctx.state.updates.current.state !== 'available') fail('update.not_available');
      return fail('core.no_host', 'updates.openDownloadPage');
    }),
  'updates.recovery': (_input, { state }) => ({ recovery: state.updates.recovery }),
  'updates.goBack': (_input, { state }) =>
    state.updates.recovery ? fail('core.no_host', 'os.confirm') : fail('update.no_recovery'),
};
