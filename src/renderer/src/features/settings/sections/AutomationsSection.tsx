import { useTranslation } from 'react-i18next';
import { SubscriptionList } from '@/features/automations';
import { ON_THIS_COMPUTER, useQuery } from '@/services';
import { NumberSetting } from '../components/NumberSetting';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { useSettingValues } from '../lib/use-setting-values';
import { WebhookAddress } from './WebhookAddress';

/**
 * Settings → Automations (L26 §5.1, L18 §11): the limits of every automation, how Koda looks for
 * events, and the addresses of its webhook listener. Values of the network and of the power of
 * this computer change at this computer only (L26 §7).
 */
export function AutomationsSection() {
  const { t } = useTranslation('settings');
  const { query, values, number, write } = useSettingValues();
  const { data: remote } = useQuery('remote.status', {});
  const { data: overview } = useQuery('automations.overview', {});
  if (query.status !== 'ready' || !values) return <QueryNotice query={query} />;
  const base = values['automations.webhookBaseUrl'];
  const wake = values['automations.wakeToRun'];
  const away = !ON_THIS_COMPUTER;
  const relayWebhooks = values['automations.relayWebhooks'] === true;
  // The room makes the address. Whether the relay answers now is only a hint (L18 §5.5).
  const relayed =
    remote?.enabled === true && remote.reach === 'relay' && Boolean(remote.relay?.roomId);
  return (
    <>
      <SettingGroup
        advanced
        id="automationLimits"
        attention={overview?.wakeFailed === true && wake === true}
      >
        <NumberSetting
          id="maxRunsPerHour"
          value={number('automations.maxRunsPerHour')}
          min={10}
          max={300}
          unit={t('units.runs', { count: number('automations.maxRunsPerHour') ?? 0 })}
          onSave={(next) => write('maxRunsPerHour', 'automations.maxRunsPerHour', next)}
        />
        <NumberSetting
          id="autoPauseAfter"
          value={number('automations.autoPauseAfter')}
          min={2}
          max={20}
          unit={t('units.failures', { count: number('automations.autoPauseAfter') ?? 0 })}
          onSave={(next) => write('autoPauseAfter', 'automations.autoPauseAfter', next)}
        />
        <SettingRow
          id="wakeToRun"
          detail={t('automations.wake_to_run_note')}
          below={
            overview?.wakeFailed && wake === true ? (
              <p role="status" className="text-xs text-warning">
                {t('automations.wake_failed')}
              </p>
            ) : null
          }
        >
          {typeof wake === 'boolean' ? (
            <SettingSwitch
              rowId="wakeToRun"
              checked={wake}
              disabled={away}
              onCheckedChange={(next) => void write('wakeToRun', 'automations.wakeToRun', next)}
            />
          ) : (
            <span className="text-xs text-fg-muted">{t('query.unavailable')}</span>
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup advanced id="automationEvents">
        <NumberSetting
          id="eventPollSeconds"
          value={number('automations.eventPollSeconds')}
          min={30}
          max={900}
          unit={t('units.seconds', { count: number('automations.eventPollSeconds') ?? 0 })}
          onSave={(next) => write('eventPollSeconds', 'automations.eventPollSeconds', next)}
        />
        <NumberSetting
          id="reconcileMinutes"
          value={number('automations.reconcileMinutes')}
          min={5}
          max={60}
          unit={t('units.minutes', { count: number('automations.reconcileMinutes') ?? 0 })}
          onSave={(next) => write('reconcileMinutes', 'automations.reconcileMinutes', next)}
        />
      </SettingGroup>

      <SettingGroup
        advanced
        id="automationWebhooks"
        description={away ? t('automations.thisComputerOnly') : undefined}
      >
        <WebhookAddress value={typeof base === 'string' ? base : null} disabled={away} />
        <NumberSetting
          id="webhookPort"
          value={number('automations.webhookPort')}
          min={1024}
          max={65_535}
          plain
          disabled={away}
          onSave={(next) => write('webhookPort', 'automations.webhookPort', next)}
        />
        <SettingRow
          id="relayWebhooks"
          detail={
            <span className="flex flex-col gap-0.5">
              {relayed ? null : <span>{t('automations.relayOff')}</span>}
              <span className={relayWebhooks ? 'text-warning' : undefined}>
                {t('automations.relay_webhooks_risk')}
              </span>
              <span>{t('automations.relayNotForAll')}</span>
            </span>
          }
        >
          <SettingSwitch
            rowId="relayWebhooks"
            checked={relayWebhooks}
            // Off stays possible without a relay: a setting that is on must not be stuck.
            disabled={away || (!relayed && !relayWebhooks)}
            onCheckedChange={(next) =>
              void write('relayWebhooks', 'automations.relayWebhooks', next)
            }
          />
        </SettingRow>
        <SettingRow id="subscriptions" below={<SubscriptionList />} />
      </SettingGroup>
    </>
  );
}
