import { AsyncIteratorClass } from '@orpc/contract';
import {
  isActive,
  parseBridgeResult,
  type BridgeParams,
  type BridgeResult,
} from '@koda/contracts/host-bridge';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type { ReleaseServices } from '@koda/contracts/rpc/connection-service';
import { eventBuffer, KodaError, type Clock } from '../kernel';
import type { UpdatesDeps, UpdateState } from './ports';

type Method = Parameters<UpdatesDeps['bridge']['call']>[0];
type Status = KodaOutputs['updates']['status'];
type Frame = Status extends AsyncIterable<infer F> ? F : never;

/** A download tells each percent. */
const KEPT = 256;

const refuse = (code: KodaErrorCode) => (): never => {
  throw new KodaError(code);
};
const NONE: { [M in Method]: () => BridgeResult<M> } = {
  'update.check': refuse('update.off'),
  'update.download': refuse('update.off'),
  'update.install': refuse('update.off'),
  'update.openDownloadPage': refuse('update.not_available'),
  'update.recovery': () => ({ recovery: null }),
  'update.goBack': refuse('update.no_recovery'),
};
/**
 * A Core without a desktop has no updater. It answers as main does in a build of the source, so a
 * window over dev attach shows what is so and no error of a missing computer (R5630).
 */
export const noUpdater: UpdatesDeps['bridge'] = {
  call: async (method) => NONE[method](),
};

/**
 * The state that main tells, as a stream and as events, and the calls to main (L29 §3, §4.1). A phone
 * only reads: the contract gives it no other procedure.
 */
export function createUpdates(deps: UpdatesDeps & { clock: Clock }) {
  const changes = eventBuffer<UpdateState>(deps.clock, KEPT);
  let state = deps.initial;
  let head = 0;
  let told = '';

  function heard(update: UpdateState): void {
    const before = state;
    state = update;
    head += 1;
    changes.push(update);
    // An event is for something new: each check comes back to the version that waits.
    if (update.state === 'available' && told !== `available ${update.version}`) {
      told = `available ${update.version}`;
      deps.bus.emit('update.available', { version: update.version, mode: update.mode });
    } else if (update.state === 'ready' && told !== `ready ${update.version}`) {
      told = `ready ${update.version}`;
      deps.bus.emit('update.downloaded', { version: update.version });
    } else if (update.state === 'error' && before.state !== 'error') {
      deps.bus.emit('update.failed', { code: update.error.code });
    }
  }

  /** The state at once, then each new one. */
  function watch(signal?: AbortSignal) {
    const from = head;
    const first = state;
    const rest = changes.read(from, signal);
    let sent = false;
    return new AsyncIteratorClass<Frame, void>(
      async () => {
        if (sent) return rest.next();
        sent = true;
        return { done: false, value: { type: 'snapshot' as const, value: first, cursor: from } };
      },
      async () => void (await rest.return()),
    );
  }

  /** Main is another process, so its answer is checked. */
  async function ask<M extends Method>(method: M, params: BridgeParams<M>) {
    const parsed = parseBridgeResult(
      'core-to-main',
      method,
      await deps.bridge.call(method, params),
    );
    if (!parsed.success) throw new KodaError('core.internal', { detail: `${method} answer` });
    return parsed.data;
  }
  const seq = () => deps.changeSeq();
  const OK = { ok: true } as const;

  return {
    heard,
    services: {
      status: (_input, { signal }) => watch(signal),
      check: async ({ installAnyway = false }) => ({
        value: await ask('update.check', { installAnyway }),
        changeSeq: seq(),
      }),
      download: async () => ({ value: await ask('update.download', {}), changeSeq: seq() }),
      async install({ force = false }) {
        const activity = deps.activity();
        // Main ends Koda, and what agents do ends with it (L01 §5.5).
        if (!force && state.state === 'ready' && isActive(activity))
          throw new KodaError('app.runs_active', { params: { count: activity.runningRuns } });
        await ask('update.install', { force });
        return { value: OK, changeSeq: seq() };
      },
      async openDownloadPage() {
        await ask('update.openDownloadPage', {});
        return { value: OK, changeSeq: seq() };
      },
      recovery: () => ask('update.recovery', {}),
      async goBack({ version }) {
        await ask('update.goBack', { version });
        return { value: OK, changeSeq: seq() };
      },
    } satisfies NonNullable<ReleaseServices['updates']>,
    close: changes.close,
  };
}
export type UpdatesModule = ReturnType<typeof createUpdates>;
