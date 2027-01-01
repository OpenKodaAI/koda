import type { Providers } from '../../providers';
import {
  createUsageAlerts,
  createUsageLifecycle,
  type UsageAlerts,
  type UsageLifecycle,
} from '../../usage';
import { settingOf } from './setting-of';
import type { buildSettings } from './settings';
import type { Kernel } from './types';

export interface UsageUpkeep {
  lifecycle: UsageLifecycle;
  alerts: UsageAlerts;
  start(): void;
}

/** The background work of the ledger and its alerts (L21 §5.6, §5.7, §5.11). */
export function buildUsageUpkeep(
  k: Kernel,
  deps: {
    settings: Pick<ReturnType<typeof buildSettings>, 'settings'>;
    providers: Pick<Providers, 'plans'>;
  },
): UsageUpkeep {
  const lifecycle = createUsageLifecycle({
    db: k.db,
    feed: k.feed,
    clock: k.clock,
    logger: k.logger,
    timezone: () => {
      const value = k.settings.get('timezone');
      return typeof value === 'string' ? value : 'auto';
    },
    retentionDays: () => settingOf(k, 'usage.retentionDays'),
  });
  const alerts = createUsageAlerts({
    db: k.db,
    feed: k.feed,
    events: k.events,
    domainBus: k.domainBus,
    clock: k.clock,
    logger: k.logger,
    plans: deps.providers.plans,
  });
  deps.settings.settings.subscribe((change) => {
    if (change.key === 'timezone') lifecycle.compareZone();
  });
  // A computer that travelled asleep wakes in another zone.
  k.bus.on('power.resumed', () => lifecycle.compareZone());
  k.bus.on('core.stopping', () => {
    lifecycle.stop();
    alerts.stop();
  });
  return { lifecycle, alerts, start: () => lifecycle.start() };
}
