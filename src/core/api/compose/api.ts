import { randomBytes } from 'node:crypto';
import type { Activity } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { Hello, SystemInfo } from '@koda/contracts/rpc';
import { createBoot } from '../boot';
import { createIdempotencyStore } from '../idempotency';
import type { Lifecycle } from '../lifecycle';
import { passThroughGuards } from '../port-defaults';
import type { RpcGuards } from '../ports';
import { createRateLimiter } from '../rate-limit';
import { createRouter, type KodaRouter, type ModuleFacades } from '../router';
import { capabilitiesOf, servedProcedures } from '../routes/shared';
import { IDLE_ACTIVITY, createSystemFacade, realProcessStats } from '../system-facade';
import type { SystemFacade } from '../routes/system';
import type { SettingsService } from '../../settings';
import type { Kernel } from './types';

export interface ApiParts {
  facades: ModuleFacades;
  /** `system.boot`'s settings part when the settings facade is overridden by a test. */
  settings: SettingsService;
  /** Guards of composed modules (`accessLoader`, `disk`); test overrides still win. */
  guards: Partial<RpcGuards>;
  lifecycle: Lifecycle;
  info(): SystemInfo;
  hello(principal: Principal): Hello;
  buildId: string;
  /** L01 §5.5 counts (`core/status`); absent = idle (a router built for a test). */
  activity?: () => Activity;
}

/**
 * Step 8 of the M1 breakdown §2.5: the RPC guards (idempotency, rate limit, stream registry and
 * the modules' guards), the `system.*` facade and the router. Returns the advertised capabilities.
 */
export function buildApi(
  k: Kernel,
  parts: ApiParts,
): {
  router: KodaRouter;
  guards: RpcGuards;
  activity(): Activity;
  capabilities: string[];
  system: SystemFacade;
} {
  const { config, ports, opened, clock } = k;
  const guards: RpcGuards = {
    ...passThroughGuards(),
    idempotency: createIdempotencyStore({
      db: k.db,
      clock,
      hmacKey: randomBytes(32),
      bootStartedAt: opened.startedAt,
    }),
    rateLimit: createRateLimiter(clock),
    ...parts.guards,
    ...k.overrides.guards,
  };
  const { facades } = parts;
  const boot = createBoot({
    hello: parts.hello,
    ...facades,
    settings: facades.settings ?? parts.settings,
  });
  const activity = parts.activity ?? ((): Activity => IDLE_ACTIVITY);
  const system = createSystemFacade({
    clock,
    bus: k.bus,
    feed: k.feed,
    streams: guards.streams,
    lifecycle: parts.lifecycle,
    dataDir: opened.layout.root,
    safeMode: config.safeMode,
    coreVersion: opened.appVersion,
    buildId: parts.buildId,
    platform: ports.runtime.platform,
    arch: ports.runtime.arch ?? process.arch,
    startedAt: opened.startedAt,
    info: parts.info,
    hello: parts.hello,
    boot,
    activity,
    host: ports.host,
    eventLoop: ports.eventLoop,
    processStats: ports.processStats ?? realProcessStats,
    freeDiskBytes: ports.freeDiskBytes,
  });
  const router = createRouter({ system, ...facades });
  return {
    router,
    guards,
    activity,
    system,
    capabilities: capabilitiesOf(servedProcedures(router)),
  };
}
