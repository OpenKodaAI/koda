import { Buffer } from 'node:buffer';
import {
  CoreToMainMessageSchema,
  bridgeTimeoutMs,
  parseBridgeResult,
  type BridgeParams,
  type BridgeReply,
  type BridgeResult,
  type CoreToMainMessage,
  type CoreToMainMethod,
} from '@koda/contracts/host-bridge';
import { toKodaError } from '@koda/contracts/errors';
import { KodaError, type Clock } from '../kernel';
import type { HostBridge, KeyWrapper } from './ports';

interface Pending {
  method: CoreToMainMethod;
  resolve(result: unknown): void;
  reject(error: KodaError): void;
  cancelTimer(): void;
}

/** The Core side of the main bridge: calls out, replies in. */
export interface BridgeClient extends HostBridge {
  /** Feed every `reply` message main sends; replies to unknown ids are ignored. */
  handleReply(reply: BridgeReply): void;
  /** Fails every open call with `error` (main went away). */
  failAll(error: KodaError): void;
  pending(): number;
}

/**
 * Core → main calls with correlation ids and timeouts (L01 §3.6). Each call gets the next
 * positive integer id; the message is validated with the contract schema before it is posted;
 * the reply's result is validated against the method's result schema. No reply within the
 * method's timeout (10 s unless the contract says otherwise; dialogs have none) fails
 * `core.host_timeout` (retryable); an error reply fails with main's code.
 */
export function createBridgeClient(deps: {
  clock: Clock;
  post(message: CoreToMainMessage): void;
}): BridgeClient {
  const open = new Map<number, Pending>();
  let nextId = 1;

  return {
    call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>> {
      const id = nextId;
      nextId = nextId >= Number.MAX_SAFE_INTEGER ? 1 : nextId + 1;
      const parsed = CoreToMainMessageSchema.safeParse({ type: 'call', id, method, params });
      if (!parsed.success) {
        return Promise.reject(new KodaError('core.internal', { detail: `bad params: ${method}` }));
      }
      return new Promise<BridgeResult<M>>((resolve, reject) => {
        const timeoutMs = bridgeTimeoutMs('core-to-main', method);
        const cancelTimer =
          timeoutMs === null
            ? () => undefined
            : deps.clock.setTimer(timeoutMs, () => {
                open.delete(id);
                reject(new KodaError('core.host_timeout', { detail: `${method} ${timeoutMs} ms` }));
              });
        open.set(id, {
          method,
          resolve: (result) => resolve(result as BridgeResult<M>),
          reject,
          cancelTimer,
        });
        try {
          deps.post(parsed.data);
        } catch (error) {
          open.delete(id);
          cancelTimer();
          reject(new KodaError('core.host_timeout', { detail: `${method}: ${String(error)}` }));
        }
      });
    },
    handleReply(reply) {
      const pending = open.get(reply.id);
      if (!pending) return;
      open.delete(reply.id);
      pending.cancelTimer();
      if (!reply.ok) {
        // A reply error is main's own KodaError (`net.blocked_scheme`, `vault.unreadable`, …).
        pending.reject(toKodaError({ data: reply.error }));
        return;
      }
      const result = parseBridgeResult('core-to-main', pending.method, reply.result);
      if (result.success) pending.resolve(result.data);
      else
        pending.reject(new KodaError('core.internal', { detail: `bad reply: ${pending.method}` }));
    },
    failAll(error) {
      for (const [id, pending] of [...open]) {
        open.delete(id);
        pending.cancelTimer();
        pending.reject(error);
      }
    },
    pending: () => open.size,
  };
}

/**
 * The vault's key wrapper over the bridge (L03 §5.1): `safeStorage` in main, asynchronously.
 * Main keeps no copy of the key; an unwrap main cannot decrypt fails `vault.unreadable`.
 */
export function bridgeKeyWrapper(bridge: HostBridge): KeyWrapper {
  return {
    backend: () => bridge.call('vault.backend', {}),
    async wrap(key) {
      return (await bridge.call('vault.wrap', { key })).wrapped;
    },
    async unwrap(wrapped) {
      if (wrapped.length === 0 || Buffer.from(wrapped, 'base64').length === 0) {
        throw new KodaError('vault.unreadable');
      }
      return (await bridge.call('vault.unwrap', { wrapped })).key;
    },
  };
}
