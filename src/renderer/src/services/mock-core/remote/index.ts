import type { MockHandlers } from '../handlers/types';
import type { InputOf } from '../../procedures';
import { result } from '../kernel';
import { deviceHandlers } from './devices';
import { pairingHandlers } from './pairing';
import { configure, disable, enable, statusView } from './server';
import type { RemoteValues } from './state';

/** `remote.*` as the computer that runs Koda uses it (L24 §3.1). What only a phone calls is absent. */
export const remoteHandlers: MockHandlers = {
  'remote.status': (_input, ctx) => statusView(ctx),
  'remote.configure': async (input, ctx) => {
    const { idempotencyKey: _, ...change } = input;
    await configure(ctx, change as Partial<RemoteValues>);
    const seq = ctx.state.remote.changed();
    return result(statusView(ctx), seq);
  },
  'remote.enable': async (_input, ctx) => {
    await enable(ctx);
    const seq = ctx.state.remote.changed();
    return result(statusView(ctx), seq);
  },
  'remote.disable': (_input, ctx) => {
    disable(ctx);
    const seq = ctx.state.remote.changed();
    return result(statusView(ctx), seq);
  },
  'remote.endInputGrant': (input, ctx) => {
    const { terminalId, deviceId } = input as InputOf<'remote.endInputGrant'>;
    const ended = ctx.state.code.terminals.endInput(terminalId, deviceId);
    return result({ ended }, ctx.kernel.head);
  },
  ...pairingHandlers,
  ...deviceHandlers,
};
