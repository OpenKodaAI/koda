import type { Activity } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { Boot, Health, Hello, KodaInputs, KodaOutputs, SystemInfo } from '@koda/contracts/rpc';
import { toIso, type Clock, type EventBus, type KernelEvents } from '../../kernel';
import type { ChangeFeed } from '../../db';
import { watchChanges } from '../feed-stream';
import type { StreamRegistry } from '../ports';
import { call, type Implementer, type MaybePromise } from './shared';

/**
 * Package P1 (L01 §3.3): `system.*`, `feed.*`, `streams.*`. Unlike the module facades this one is
 * always present: compose builds it (`system-facade.ts`) from the kernel, the change feed, the
 * stream registry and the boot aggregator.
 */
export interface SystemFacade {
  clock: Clock;
  bus: EventBus<KernelEvents>;
  feed: ChangeFeed;
  streams: StreamRegistry;
  info(): SystemInfo;
  /** `system.hello`; fails `contract.incompatible` when `contractVersion` does not match (§5.9). */
  hello(principal: Principal, contractVersion: string): Hello;
  boot(principal: Principal): MaybePromise<Boot>;
  health(): Health;
  activity(): Activity;
  /** Asks the supervisor to restart the Core normally; a no-op outside safe mode. */
  leaveSafeMode(): void;
  version(): KodaOutputs['system']['v1']['version'];
  metrics(): KodaOutputs['system']['v1']['metrics'];
}

/** `system.permissions.*` (L26 §5.14). */
export interface PermissionsFacade {
  list(): Promise<KodaOutputs['system']['permissions']['list']>;
  request(
    input: KodaInputs['system']['permissions']['request'],
  ): Promise<KodaOutputs['system']['permissions']['request']>;
}

export function systemRoutes(
  os: Implementer,
  system: SystemFacade,
  permissions?: PermissionsFacade,
) {
  const ok = () => ({ value: { ok: true as const }, changeSeq: system.feed.head() });
  return {
    system: {
      ping: os.system.ping.handler(({ input }) => ({
        ok: true as const,
        ...(input.nonce === undefined ? {} : { nonce: input.nonce }),
        at: toIso(system.clock.now()),
      })),
      info: os.system.info.handler(() => system.info()),
      hello: os.system.hello.handler(({ input, context }) =>
        system.hello(context.principal, input.contractVersion),
      ),
      boot: os.system.boot.handler(({ context }) => system.boot(context.principal)),
      health: os.system.health.handler(() => system.health()),
      activity: os.system.activity.handler(() => system.activity()),
      leaveSafeMode: os.system.leaveSafeMode.handler(() => {
        system.leaveSafeMode();
        return ok();
      }),
      permissions: {
        list: os.system.permissions.list.handler(
          call('system.permissions.list', permissions?.list),
        ),
        request: os.system.permissions.request.handler(
          call('system.permissions.request', permissions?.request),
        ),
      },
      v1: {
        version: os.system.v1.version.handler(() => system.version()),
        metrics: os.system.v1.metrics.handler(() => system.metrics()),
      },
    },
    feed: {
      changes: os.feed.changes.handler(({ input, signal, context }) =>
        watchChanges(system, {
          after: input.after,
          topics: input.topics,
          signal: context.stream?.signal ?? signal ?? new AbortController().signal,
          credit: context.stream?.credit,
          acknowledgeable: (context.stream?.streamId ?? null) !== null,
        }),
      ),
    },
    streams: {
      cancel: os.streams.cancel.handler(({ input, context }) => {
        system.streams.cancel(context.clientId, input.streamId);
        return ok();
      }),
      ack: os.streams.ack.handler(({ input, context }) => {
        system.streams.ack(context.clientId, input.streamId, input.cursor);
        return ok();
      }),
    },
  };
}
