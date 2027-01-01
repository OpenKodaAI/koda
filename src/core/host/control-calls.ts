import type { CoreToMainMessage, MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { Core, EventLoopMonitor } from '../api';
import { KodaError, asKodaError } from '../kernel';

type ControlCall = Extract<MainToCoreMessage, { type: 'call' }>;

/** Pings must work during boot. All other control requests need an open Core. */
export async function answerControlCall(
  call: ControlCall,
  core: Core | undefined,
  eventLoop: EventLoopMonitor | undefined,
  send: (message: CoreToMainMessage) => void,
): Promise<void> {
  const { id } = call;
  try {
    if (call.method === 'ping') {
      const state = core?.lifecycle.state ?? 'booting';
      const eventLoopLagMs = Math.max(0, eventLoop?.lagMs() ?? 0);
      send({ type: 'reply', id, ok: true, result: { state, eventLoopLagMs } });
      return;
    }
    if (!core) throw new KodaError('core.starting');
    const result =
      call.method === 'activity.read'
        ? core.activity()
        : await core.hostCall(call.method, call.params);
    send({ type: 'reply', id, ok: true, result });
  } catch (error) {
    send({ type: 'reply', id, ok: false, error: asKodaError(error).toJSON() });
  }
}
