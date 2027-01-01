import {
  AlertThresholdSchema,
  type ProviderLimits,
  type UsageAlertRule,
} from '@koda/contracts/entities/reports';
import { idSchema } from '@koda/contracts/schemas/ids';
import type * as z from 'zod';
import { publishEvent, type ChangeFeed, type Db, type EventStore, type WriteTx } from '../../db';
import { KodaError, type Clock, type DomainBus, type Logger } from '../../kernel';
import type { CredentialWindow, PlanSource } from '../report-ports';
import { samePeriod } from './period';

export { SAME_PERIOD_MS, samePeriod } from './period';

export interface UsageAlertsDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  domainBus: DomainBus;
  clock: Clock;
  logger: Logger;
  plans: Pick<PlanSource, 'windows' | 'limits'>;
}

export interface AlertRuleInput {
  providerId: string;
  enabled?: boolean | undefined;
  threshold?: z.infer<typeof AlertThresholdSchema> | undefined;
}

/** "Notify me at N%" (L21 §4.2, §5.11). */
export interface UsageAlerts {
  limits(): ProviderLimits[];
  setRule(input: AlertRuleInput): { value: UsageAlertRule; changeSeq: number };
  stop(): void;
}

const DEFAULT_RULE: UsageAlertRule = { enabled: true, threshold: 0.8 };
/** The period of a window whose reset time is not known. */
const OPEN = 'open';

export function createUsageAlerts(deps: UsageAlertsDeps): UsageAlerts {
  const { db, clock, plans } = deps;
  const { conn } = db;
  const ruleOf = conn.prepare(
    'select enabled, threshold from usage_alert_rules where provider_id = ?',
  );
  const saveRule = conn.prepare(
    `insert into usage_alert_rules (provider_id, enabled, threshold, updated_at)
     values (@providerId, @enabled, @threshold, @at)
     on conflict (provider_id) do update set enabled = excluded.enabled,
       threshold = excluded.threshold, updated_at = excluded.updated_at`,
  );
  const known = conn.prepare('select 1 from provider_connections where id = ?').pluck();
  const KEY =
    'provider_id = @connectionId and credential_id = @credentialId and window_key = @windowKey';
  const firedFor = conn.prepare(`select period_key from usage_alert_state where ${KEY}`).pluck();
  const fire = conn.prepare(
    `insert into usage_alert_state (provider_id, credential_id, window_key, period_key, fired_at)
     values (@connectionId, @credentialId, @windowKey, @period, @at)`,
  );
  const follow = conn.prepare(`update usage_alert_state set period_key = @period where ${KEY}`);
  const arm = conn.prepare(`delete from usage_alert_state where ${KEY}`);
  const armProvider = conn.prepare('delete from usage_alert_state where provider_id = ?');
  const armWindow = conn.prepare(
    'delete from usage_alert_state where credential_id = ? and window_key = ?',
  );

  function rule(providerId: string): UsageAlertRule {
    const row = ruleOf.get(providerId) as { enabled: number; threshold: number } | undefined;
    if (!row) return DEFAULT_RULE;
    return { enabled: row.enabled === 1, threshold: AlertThresholdSchema.parse(row.threshold) };
  }

  /** Whether the period an alert fired for is the one that the window is in now. */
  function current(period: string, window: CredentialWindow): boolean {
    // A period without a reset time lasts until the use falls or the window resets, and one that
    // ends at a known time goes on until then when a report brings no time.
    if (period === OPEN) return true;
    if (window.resetsAt === null) return clock.now() < Number(period);
    return samePeriod(Number(period), window.resetsAt);
  }

  function evaluate(tx: WriteTx, window: CredentialWindow): void {
    const { connectionId, credentialId, windowKey, used, resetsAt } = window;
    if (used === null || (resetsAt !== null && resetsAt <= clock.now())) return;
    const { enabled, threshold } = rule(connectionId);
    if (!enabled) return;
    const key = { connectionId, credentialId, windowKey };
    const period = resetsAt === null ? OPEN : String(resetsAt);
    let fired = firedFor.get(key) as string | undefined;
    if (
      fired !== undefined &&
      (!current(fired, window) || (resetsAt === null && used < threshold))
    ) {
      arm.run(key);
      fired = undefined;
    }
    if (fired !== undefined) {
      if (resetsAt !== null && fired !== period) follow.run({ ...key, period });
      return;
    }
    if (used < threshold) return;
    fire.run({ ...key, period, at: clock.now() });
    publishEvent(
      deps,
      tx,
      'usage_alert.triggered',
      'system',
      {
        providerId: idSchema('prv').parse(connectionId),
        credentialId: idSchema('crd').parse(credentialId),
        windowKey,
        used,
        threshold,
      },
      { entityKind: 'provider', entityId: connectionId },
    );
  }

  const offUpdated = deps.domainBus.on('usage_window.updated', (event) => {
    const window = plans
      .windows()
      .find((w) => w.credentialId === event.credentialId && w.windowKey === event.windowKey);
    if (window) db.write((tx) => evaluate(tx, window));
  });
  const offReset = deps.domainBus.on('usage_window.reset', (event) => {
    db.write(() => armWindow.run(event.credentialId, event.windowKey));
  });

  return {
    limits: () =>
      plans.limits().map(({ connectionId, windows, history }) => ({
        providerId: idSchema('prv').parse(connectionId),
        windows,
        history,
        rule: rule(connectionId),
      })),
    setRule(input) {
      const { providerId } = input;
      if (known.get(providerId) === undefined)
        throw new KodaError('usage.invalid_filter', { detail: 'unknown connection' });
      return db.write((tx) => {
        const before = rule(providerId);
        const value: UsageAlertRule = {
          enabled: input.enabled ?? before.enabled,
          threshold: input.threshold ?? before.threshold,
        };
        saveRule.run({
          providerId,
          enabled: value.enabled ? 1 : 0,
          threshold: value.threshold,
          at: clock.now(),
        });
        // A rule that changed arms every window again and looks at each one now.
        if (value.enabled !== before.enabled || value.threshold !== before.threshold) {
          armProvider.run(providerId);
          for (const window of plans.windows())
            if (window.connectionId === providerId) evaluate(tx, window);
        }
        const changeSeq = deps.feed.append(tx, [
          { topic: 'usage', entityId: null, op: 'invalidate' },
        ]);
        return { value, changeSeq };
      });
    },
    stop() {
      offUpdated();
      offReset();
    },
  };
}
