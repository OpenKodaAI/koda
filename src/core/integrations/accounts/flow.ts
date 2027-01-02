import { AsyncIteratorClass } from '@orpc/contract';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { IntegrationConnectEvent as Event } from '@koda/contracts/entities/connection-flows';
import { STREAM_LIMITS } from '@koda/contracts/rpc/common';
import { KodaError, Waker, toIso, type Clock } from '../../kernel';
import { carried } from '../../mcp';
import type { IntegrationIdentity } from '../ports';
import type { IntegrationAccountDeps } from './ports';
import type { KodaInputs } from '@koda/contracts/rpc';

export type Start = KodaInputs['integrations']['startConnect'];
const lifetime = 600000;
/** For the steps after the sign-in. The grant waits ten minutes for its account, so this is less. */
const afterGrant = 540000;
export const invalid = () => new KodaError('rpc.invalid_input');
export const unavailable = () => new KodaError('integrations.method_unavailable');
export const limit = () => new KodaError('integrations.limit_reached');
export function local(caller: ConnectionCaller) {
  if (caller.principal !== 'local-desktop' || !caller.clientId)
    throw new KodaError('rpc.forbidden', { params: { reason: 'local_only' } });
  caller.signal?.throwIfAborted();
}
export class Connection {
  private readonly history: Event[] = [];
  private readonly listeners = new Set<Waker<'changed'>>();
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private timer: () => void;
  /** When the person has to have signed in. */
  readonly endsAt: number;
  private unnamed?: Pick<IntegrationIdentity, 'name' | 'handle'>;
  private accept?: (value: IntegrationIdentity) => void;
  constructor(
    private readonly clock: Clock,
    readonly caller: ConnectionCaller,
    private readonly ended: () => void,
  ) {
    this.endsAt = clock.now() + lifetime;
    this.timer = clock.setTimer(lifetime, () => this.lapse());
    const abort = () => this.cancel();
    caller.signal?.addEventListener('abort', abort, { once: true });
    this.signal.addEventListener(
      'abort',
      () => caller.signal?.removeEventListener('abort', abort),
      { once: true },
    );
  }
  emit(event: Event) {
    if (this.signal.aborted) return;
    this.history.push(event);
    for (const w of this.listeners) w.notify('changed');
    if (['failed', 'completed', 'cancelled'].includes(event.state)) {
      this.timer();
      this.controller.abort();
      this.ended();
    }
  }
  cancel() {
    this.emit({ state: 'cancelled' });
  }
  fail(error: unknown) {
    this.emit({
      state: 'failed',
      error: carried(error, 'integrations.method_unavailable').toJSON(),
    });
  }
  /** The vendor gave access. The time starts again, and a name that nobody types is not missed. */
  granted({ name, handle }: Pick<IntegrationIdentity, 'name' | 'handle'>) {
    if (this.signal.aborted) return;
    this.timer();
    this.unnamed = { name, handle };
    this.timer = this.clock.setTimer(afterGrant, () => this.lapse());
  }
  private lapse() {
    if (this.accept && this.unnamed) this.name(this.unnamed.name, this.unnamed.handle);
    else this.fail(new KodaError('mcp.oauth_timed_out'));
  }
  ask(accountId: string) {
    this.signal.throwIfAborted();
    return new Promise<IntegrationIdentity>((resolve, reject) => {
      const abort = () => reject(invalid());
      this.signal.addEventListener('abort', abort, { once: true });
      this.accept = (value) => {
        this.signal.removeEventListener('abort', abort);
        resolve({ ...value, externalId: accountId });
      };
      this.emit({ state: 'needs-name' });
    });
  }
  name(name: string, handle: string) {
    if (!this.accept || this.signal.aborted || !name.trim()) throw invalid();
    this.accept({ externalId: '', name: name.trim(), handle: handle.trim() });
    delete this.accept;
  }
  private async *frames(signal: AbortSignal) {
    const w = new Waker<'changed'>(this.clock);
    this.listeners.add(w);
    let cursor = 0;
    try {
      while (!signal.aborted) {
        if (cursor < this.history.length) {
          const items = this.history.slice(cursor);
          cursor += items.length;
          yield { type: 'items' as const, items, cursor };
        } else if (this.signal.aborted) {
          yield { type: 'end' as const, reason: 'completed' as const };
          return;
        } else if ((await w.wait(STREAM_LIMITS.heartbeatMs, signal)) === 'timeout')
          yield { type: 'heartbeat' as const, at: toIso(this.clock.now()) };
      }
    } finally {
      this.listeners.delete(w);
    }
  }
  stream(caller: ConnectionCaller) {
    const ctl = new AbortController();
    const it = this.frames(
      caller.signal ? AbortSignal.any([ctl.signal, caller.signal]) : ctl.signal,
    );
    return new AsyncIteratorClass(
      () => it.next(),
      async () => {
        ctl.abort();
        await it.return();
      },
    );
  }
}
export function connections(
  deps: IntegrationAccountDeps,
  connect: (input: Start, flow: Connection) => Promise<void>,
) {
  const active = new Map<string, Connection>();
  const all = new Map<string, Connection>();
  const cleanup = new Map<string, () => void>();
  const jobs = new Map<Connection, Promise<void>>();
  let closed = false;
  function lookup(id: string, caller: ConnectionCaller) {
    local(caller);
    const flow = all.get(id);
    if (!flow || flow.caller.clientId !== caller.clientId) throw invalid();
    return flow;
  }
  function startConnect(input: Start, caller: ConnectionCaller) {
    local(caller);
    if (closed) throw unavailable();
    const { id } = input;
    deps.catalogue.get(id);
    active.get(id)?.cancel();
    if (active.size >= 3) throw limit();
    const flowId = deps.ids.ulid();
    const flow = new Connection(deps.clock, caller, () => {
      active.delete(id);
      if (!closed)
        cleanup.set(
          flowId,
          deps.clock.setTimer(lifetime, () => {
            all.delete(flowId);
            cleanup.delete(flowId);
          }),
        );
    });
    all.set(flowId, flow);
    active.set(id, flow);
    const work = connect(input, flow)
      .catch((error: unknown) => flow.fail(error))
      .finally(() => jobs.delete(flow));
    jobs.set(flow, work);
    return { value: { flowId }, changeSeq: deps.feed.head() };
  }
  function ok() {
    return { value: { ok: true as const }, changeSeq: deps.feed.head() };
  }
  async function cancelClient(clientId: string) {
    const matching = [...jobs.keys()].filter((flow) => flow.caller.clientId === clientId);
    for (const flow of matching) flow.cancel();
    await Promise.allSettled(matching.map((flow) => jobs.get(flow)));
  }
  async function close() {
    closed = true;
    for (const flow of active.values()) flow.cancel();
    for (const timer of cleanup.values()) timer();
    all.clear();
    cleanup.clear();
    await Promise.allSettled(jobs.values());
  }
  return {
    startConnect,
    close,
    cancelClient,
    cancelIntegration: (id: string) => active.get(id)?.cancel(),
    cancelConnect: async ({ flowId }: { flowId: string }, caller: ConnectionCaller) => {
      const flow = lookup(flowId, caller);
      flow.cancel();
      await jobs.get(flow);
      return ok();
    },
    nameAccount: (
      { flowId, name, handle }: KodaInputs['integrations']['nameAccount'],
      caller: ConnectionCaller,
    ) => {
      lookup(flowId, caller).name(name, handle);
      return ok();
    },
    connectFlow: ({ flowId }: { flowId: string }, caller: ConnectionCaller) =>
      lookup(flowId, caller).stream(caller),
  };
}
