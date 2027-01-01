import type { MockContext } from '../handlers/types';
import { StreamQueue } from '../simulator/stream-queue';
import { SAMPLE_PAGE, SAMPLE_SCREEN, SAMPLE_SIZE, SAMPLE_TAKEOVER } from './pictures';
import type { MockSession } from './state';

/** Two pictures a second at most, as in the Core (L23 §3.1). */
const LIVE_WINDOW_MS = 500;
const END = { type: 'end', reason: 'completed' } as const;

/** Changes of one session, in windows. */
function changes(session: MockSession, signal: AbortSignal, ctx: MockContext) {
  const queue = new StreamQueue<true>(ctx.kernel.timers, signal);
  const wake = () => queue.push(true);
  const off = ctx.state.computer.onChange((next) => {
    if (next === session) wake();
  });
  return { wake, off, next: (windowMs: number) => queue.next(windowMs) };
}

/** `computer.live`: nothing while the person has the page, and the end with the session. */
export async function* live(session: MockSession, streamId: string | undefined, ctx: MockContext) {
  const own = ctx.feed.openJournal(ctx.clientId, streamId, ctx.signal);
  const queue = changes(session, own.signal, ctx);
  let cursor = 0;
  let shown = -1;
  try {
    while (!own.signal.aborted) {
      const { state, kind, actionCount } = session.view;
      if (state === 'ended') {
        yield END;
        return;
      }
      if (state !== 'taken_over' && actionCount !== shown) {
        shown = actionCount;
        cursor += 1;
        const { jpeg } = kind === 'browser' ? SAMPLE_PAGE : SAMPLE_SCREEN;
        const items = [{ jpeg, at: ctx.kernel.iso(), ...SAMPLE_SIZE }];
        yield { type: 'items', items, cursor } as const;
        continue;
      }
      const woken = await queue.next(LIVE_WINDOW_MS);
      if (woken?.length === 0) yield { type: 'heartbeat', at: ctx.kernel.iso() } as const;
    }
  } finally {
    queue.off();
    own.close();
  }
}

/** `computer.takeover.view`: the first client has the picture, the others its time (R4452). */
export async function* takeover(
  session: MockSession,
  streamId: string | undefined,
  ctx: MockContext,
) {
  const { clientId } = ctx;
  const own = ctx.feed.openJournal(clientId, streamId, ctx.signal);
  const queue = changes(session, own.signal, ctx);
  const viewer = { clientId, wake: queue.wake };
  session.viewers.push(viewer);
  let cursor = 0;
  let sent = '';
  try {
    while (!own.signal.aborted) {
      if (session.view.state !== 'taken_over') {
        yield END;
        return;
      }
      const mine = session.viewers[0]?.clientId === clientId;
      // A new picture after each input, and again when this client becomes the first.
      const asks = mine ? { ...session.asks } : {};
      const key = JSON.stringify([mine, session.inputs.size, asks]);
      if (key !== sent) {
        sent = key;
        cursor += 1;
        const jpeg = mine ? SAMPLE_TAKEOVER : null;
        const items = [{ jpeg, at: ctx.kernel.iso(), ...SAMPLE_SIZE, ...asks }];
        yield { type: 'items', items, cursor } as const;
        continue;
      }
      const woken = await queue.next(0);
      if (woken?.length === 0) yield { type: 'heartbeat', at: ctx.kernel.iso() } as const;
    }
  } finally {
    queue.off();
    session.viewers.splice(session.viewers.indexOf(viewer), 1);
    for (const { wake } of session.viewers) wake();
    own.close();
  }
}
