import type { StatusSnapshotEntity, StatusWatchItem } from '@koda/contracts/entities/status';
import type { InputOf } from '../../procedures';
import { optionalKey, result } from '../kernel';
import { StreamQueue } from '../simulator/stream-queue';
import type { MockContext, MockHandlers } from './types';

/** L22 §3.2: changes are recomputed at most once per 250 ms for everyone (as the Core does). */
export const STATUS_COALESCE_MS = 250;
/** How often the Core samples the machine while a window is visible, and while its popover is open. */
const SAMPLE_MS = 15_000;
const DETAIL_MS = 2_000;

type Field = keyof StatusSnapshotEntity;

/** A patch carries whole fields and cannot take one away, so that needs a full snapshot (L22 §3.2). */
function change(before: StatusSnapshotEntity, after: StatusSnapshotEntity) {
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)] as Field[])].filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  if (fields.length === 0) return undefined;
  if (fields.some((key) => after[key] === undefined)) return { full: after };
  return { patch: Object.fromEntries(fields.map((key) => [key, after[key]])) };
}

const windowOf = (ctx: MockContext, id: string) => ctx.sim.status.window(`${ctx.clientId}:${id}`);

/** `status.watch`: a `full` snapshot, then patches at most every 250 ms, heartbeats between. */
async function* watch(
  ctx: MockContext,
  input: InputOf<'status.watch'>,
): AsyncGenerator<StatusWatchItem, void, undefined> {
  const { status } = ctx.sim;
  const { timers } = ctx.kernel;
  const queue = new StreamQueue<true>(timers, ctx.signal);
  const own = windowOf(ctx, input.clientId);
  own.visible = input.visible;
  if (input.focus) own.focus = input.focus;
  const off = ctx.kernel.onChange(() => queue.push(true));
  let timer: unknown;
  const sample = () => {
    timers.clearTimeout(timer);
    if (!own.visible) return;
    timer = timers.setTimeout(
      () => {
        queue.push(true);
        sample();
      },
      own.detail ? DETAIL_MS : SAMPLE_MS,
    );
  };
  own.wake = () => {
    queue.push(true);
    sample();
  };
  sample();
  let seq = 0;
  try {
    let last = status.snapshot(own.focus);
    seq += 1;
    yield { seq, full: last };
    for (;;) {
      const changes = await queue.next(STATUS_COALESCE_MS);
      if (changes === undefined) return;
      if (changes.length === 0) continue;
      const next = status.snapshot(own.focus);
      const item = change(last, next);
      last = next;
      if (!item) continue;
      seq += 1;
      yield { seq, ...item };
    }
  } finally {
    off();
    timers.clearTimeout(timer);
    delete own.wake;
  }
}

const ok = { ok: true } as const;

export const statusHandlers: MockHandlers = {
  'status.snapshot': (input, ctx) =>
    ctx.sim.status.snapshot((input as InputOf<'status.snapshot'>).focus),
  'status.watch': (input, ctx) => watch(ctx, input as InputOf<'status.watch'>),
  'status.setFocus': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'status.setFocus', () => {
      const { clientId, conversationId, worktreeId } = input as InputOf<'status.setFocus'>;
      const own = windowOf(ctx, clientId);
      own.focus = { conversationId, worktreeId };
      own.wake?.();
      return result(ok, ctx.kernel.head);
    }),
  // The idle simulator rests while the window is hidden, as the old renderer simulator did.
  'status.setVisibility': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'status.setVisibility', () => {
      const { clientId, visible, detail } = input as InputOf<'status.setVisibility'>;
      ctx.sim.setHidden(!visible);
      const own = windowOf(ctx, clientId);
      own.visible = visible;
      if (detail !== undefined) own.detail = detail === 'memory';
      own.wake?.();
      return result(ok, ctx.kernel.head);
    }),
  'status.syncNow': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'status.syncNow', () => {
      const started = ctx.sim.machine.syncNow((input as InputOf<'status.syncNow'>).kinds);
      return result(
        started,
        started.started > 0 ? ctx.kernel.change('status', null, 'invalidate') : ctx.kernel.head,
      );
    }),
  'status.openPort': (input, ctx) => {
    const { port, hostId } = input as InputOf<'status.openPort'>;
    ctx.sim.machine.openPort(port, hostId ?? null);
    return result(ok, ctx.kernel.head);
  },
  'status.processes': (_input, ctx) => ctx.sim.machine.processes().slice(0, 50),
};
