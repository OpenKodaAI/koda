import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { McpAuthEvent } from '@koda/contracts/entities/connection-flows';
import { STREAM_LIMITS } from '@koda/contracts/rpc/common';
import { KodaError, Waker, isKodaError, toIso, type Clock } from '../../kernel';
import type { McpSignInAttempt } from './ports';
import type { AuthOwner } from '../ports';

export const lifetime = 600000;
export const missing = () => new KodaError('mcp.oauth_flow_not_found');
export const required = () => new KodaError('mcp.auth_required');
export function sameOwner(a: AuthOwner, b: AuthOwner) {
  return 'serverId' in a
    ? 'serverId' in b && a.serverId === b.serverId
    : 'accountId' in b && a.accountId === b.accountId;
}
export function local(caller: ConnectionCaller) {
  if (caller.principal !== 'local-desktop' || !caller.clientId)
    throw new KodaError('rpc.forbidden');
  caller.signal?.throwIfAborted();
}
export interface SuppliedClient {
  clientId: string;
  secretFormId?: string | undefined;
}
export class Flow {
  private readonly events: McpAuthEvent[] = [{ state: 'discovering' }];
  private readonly subscribers = new Set<Waker<'change'>>();
  private readonly abort = new AbortController();
  readonly signal = this.abort.signal;
  private readonly cancelTimer: () => void;
  private resume: ((value: SuppliedClient | undefined) => void) | undefined;
  private done = false;
  readonly clientId: string;
  constructor(
    private readonly clock: Clock,
    readonly owner: AuthOwner,
    caller: ConnectionCaller,
    private readonly onTerminal: () => void,
    readonly attempt?: McpSignInAttempt,
  ) {
    this.clientId = caller.clientId;
    this.cancelTimer = clock.setTimer(lifetime, () => this.finish({ state: 'timed-out' }));
    const cancel = () => this.finish({ state: 'cancelled' });
    caller.signal?.addEventListener('abort', cancel, { once: true });
    this.signal.addEventListener(
      'abort',
      () => caller.signal?.removeEventListener('abort', cancel),
      { once: true },
    );
  }
  async untilCancelled<T>(work: Promise<T>) {
    this.signal.throwIfAborted();
    let abort = () => {};
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(missing());
      this.signal.addEventListener('abort', abort, { once: true });
    });
    try {
      return await Promise.race([work, interrupted]);
    } finally {
      this.signal.removeEventListener('abort', abort);
    }
  }
  get terminal() {
    return this.done;
  }
  notify(event: McpAuthEvent) {
    if (this.done) return;
    this.events.push(event);
    for (const w of this.subscribers) w.notify('change');
  }
  finish(event: McpAuthEvent) {
    if (this.done) return;
    this.notify(event);
    this.done = true;
    this.cancelTimer();
    this.abort.abort();
    if (event.state !== 'completed') this.attempt?.cancel();
    this.onTerminal();
  }
  fail(error: unknown) {
    this.finish({
      state: 'failed',
      error: new KodaError(isKodaError(error) ? error.code : 'mcp.oauth_metadata_invalid').toJSON(),
    });
  }
  wait(event: Extract<McpAuthEvent, { state: 'needs-client' | 'confirming-issuer' }>) {
    this.signal.throwIfAborted();
    return new Promise<SuppliedClient | undefined>((resolve, reject) => {
      const abort = () => {
        this.resume = undefined;
        reject(missing());
      };
      this.signal.addEventListener('abort', abort, { once: true });
      this.resume = (v) => {
        this.signal.removeEventListener('abort', abort);
        resolve(v);
      };
      this.notify(event);
    });
  }
  answer(value?: SuppliedClient) {
    const resume = this.resume;
    if (
      this.done ||
      !resume ||
      this.events.at(-1)?.state !== (value ? 'needs-client' : 'confirming-issuer')
    )
      throw missing();
    this.resume = undefined;
    resume(value);
  }
  async *stream(signal: AbortSignal) {
    const w = new Waker<'change'>(this.clock);
    this.subscribers.add(w);
    let cursor = 0;
    try {
      while (!signal.aborted) {
        if (cursor < this.events.length) {
          const items = this.events.slice(cursor);
          cursor += items.length;
          yield { type: 'items' as const, items, cursor };
          continue;
        }
        if (this.done) {
          yield { type: 'end' as const, reason: 'completed' as const };
          return;
        }
        if ((await w.wait(STREAM_LIMITS.heartbeatMs, signal)) === 'timeout')
          yield { type: 'heartbeat' as const, at: toIso(this.clock.now()) };
      }
    } finally {
      this.subscribers.delete(w);
    }
  }
}
