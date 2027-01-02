import { AsyncLocalStorage } from 'node:async_hooks';
import {
  SdkError,
  SdkErrorCode,
  type Client,
  type ElicitRequestParams,
  type ElicitResult,
} from '@modelcontextprotocol/client';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError, isKodaError, type Clock, type CancelTimer } from '../../kernel';
import type { McpAuthTarget, McpServerPolicy } from '../ports';

export interface Operation {
  runId: string;
  sessionId: string;
  caller: ConnectionCaller;
}
interface RequestOptions {
  timeout: number;
  signal?: AbortSignal | undefined;
  operation?: Operation | undefined;
}
export interface RequestHooks {
  elicit(
    policy: McpServerPolicy,
    client: Client,
    params: ElicitRequestParams,
    signal: AbortSignal,
    context?: {
      runId: string;
      sessionId: string;
      clientId?: string | undefined;
      fail(err: KodaError): void;
    },
  ): Promise<ElicitResult>;
  authorize(operation: Operation, target: McpAuthTarget, signal: AbortSignal): Promise<void>;
  /** How long a run has waited for the person, for a form or a sign-in of this server too. */
  waitedMs?(runId: string): number;
}

interface Active {
  client: Client;
  operation?: Operation | undefined;
  signal: AbortSignal;
  fail(err: KodaError): void;
  challenge?: McpAuthTarget;
}
export type Request = <T>(
  client: Client,
  fn: (client: Client, signal: AbortSignal) => Promise<T>,
  options: RequestOptions,
) => Promise<T>;

function translate(error: unknown) {
  if (isKodaError(error)) return error;
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout)
    return new KodaError('mcp.tool_timeout');
  return new KodaError('mcp.not_running');
}

function deadline(clock: Clock, options: RequestOptions, waited: () => number) {
  const ctrl = new AbortController();
  let reject!: (reason: KodaError) => void;
  const promise = new Promise<never>((_, fail) => {
    reject = fail;
  });
  let refusal: KodaError | undefined;
  let deferred: CancelTimer | undefined;
  const interrupt = (reason: KodaError) => {
    refusal ??= reason;
    reject(refusal);
    ctrl.abort();
  };
  const cancel = () => interrupt(new KodaError('rpc.cancelled'));
  const started = clock.now();
  const waitedBefore = waited();
  let stop: CancelTimer = () => {};
  // The time in which the person has the question is not the server's (L15 §4.5).
  const limit = (ms: number) => {
    stop = clock.setTimer(ms, () => {
      const worked = clock.now() - started - (waited() - waitedBefore);
      if (worked < options.timeout) limit(options.timeout - worked);
      else interrupt(new KodaError('mcp.tool_timeout'));
    });
  };
  limit(options.timeout);
  options.signal?.addEventListener('abort', cancel, { once: true });
  return {
    signal: ctrl.signal,
    promise,
    fail(error: KodaError) {
      if (refusal || ctrl.signal.aborted) return;
      refusal = error;
      // Give the SDK a turn to send cancel or decline before aborting an unresponsive caller.
      deferred = clock.setTimer(0, () => interrupt(error));
    },
    check() {
      if (refusal) throw refusal;
    },
    dispose() {
      deferred?.();
      stop();
      options.signal?.removeEventListener('abort', cancel);
      ctrl.abort();
    },
  };
}
export function createRequests(clock: Clock, hooks: RequestHooks) {
  const current = new AsyncLocalStorage<Active>();
  const peers = new WeakMap<Client, Set<Active>>();
  const request: Request = async (client, fn, options) => {
    if (options.signal?.aborted) throw new KodaError('rpc.cancelled');
    const runId = options.operation?.runId;
    const timer = deadline(clock, options, () => (runId && hooks.waitedMs?.(runId)) || 0);
    const group = peers.get(client) ?? new Set<Active>();
    peers.set(client, group);
    const slot: Active = {
      client,
      operation: options.operation,
      signal: timer.signal,
      fail: timer.fail,
    };
    group.add(slot);
    try {
      const output = await Promise.race([
        timer.promise,
        current.run(slot, () => fn(client, timer.signal)),
      ]);
      timer.check();
      if (slot.challenge) throw new KodaError('mcp.auth_required');
      return output;
    } catch (err) {
      timer.check();
      if (slot.challenge) {
        group.delete(slot);
        if (slot.operation)
          await Promise.race([
            timer.promise,
            hooks.authorize(slot.operation, slot.challenge, timer.signal),
          ]);
        throw new KodaError('mcp.auth_required');
      }
      throw translate(err);
    } finally {
      group.delete(slot);
      timer.dispose();
    }
  };
  function source(client: Client) {
    const group = peers.get(client);
    if (!group?.size) return;
    const slot = current.getStore();
    if (slot && group.has(slot) && client.getNegotiatedProtocolVersion() === '2026-07-28')
      return slot;
    if (group.size === 1) return group.values().next().value;
    for (const call of group) call.fail(new KodaError('mcp.elicitation_expired'));
  }
  return {
    request,
    stepUp(target: McpAuthTarget) {
      const slot = current.getStore();
      if (slot && peers.get(slot.client)?.has(slot)) slot.challenge ??= target;
    },
    elicit(
      policy: McpServerPolicy,
      client: Client,
      params: ElicitRequestParams,
      signal: AbortSignal,
    ) {
      const slot = source(client);
      const operation = slot?.operation;
      if (!slot || !operation || slot.signal.aborted) {
        slot?.fail(new KodaError('mcp.elicitation_expired'));
        return hooks.elicit(policy, client, params, signal);
      }
      return hooks.elicit(policy, client, params, AbortSignal.any([signal, slot.signal]), {
        runId: operation.runId,
        sessionId: operation.sessionId,
        clientId: operation.caller.clientId,
        fail: slot.fail,
      });
    },
    closed(client: Client) {
      for (const slot of peers.get(client) ?? []) slot.fail(new KodaError('mcp.not_running'));
      peers.delete(client);
    },
  };
}
