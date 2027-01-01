import { BellRing } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Select, Switch } from '@/design-system/primitives';
import { useCommand, type ProviderLimits, type UsageAlertRule } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useFormatters } from '../lib/use-formatters';

export interface AlertRuleRowProps {
  providerId: ProviderLimits['providerId'];
  /** Of the connection, so each switch has its own name. */
  name: string;
  rule: UsageAlertRule;
}

const THRESHOLDS: UsageAlertRule['threshold'][] = [0.5, 0.7, 0.8, 0.9];

/** When Koda notifies about the limits of one connection. The Core keeps the rule. */
export function AlertRuleRow({ providerId, name, rule }: AlertRuleRowProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const save = useCommand('usage.setAlertRule', {
    optimistic: (_cache, { enabled, threshold }) => [
      {
        path: 'reports.limits',
        input: {},
        update: (current) =>
          (current as ProviderLimits[] | undefined)?.map((row) =>
            row.providerId === providerId
              ? {
                  ...row,
                  rule: {
                    enabled: enabled ?? row.rule.enabled,
                    threshold: threshold ?? row.rule.threshold,
                  },
                }
              : row,
          ),
      },
    ],
  });
  const pending = save.state === 'pending';

  return (
    <div className="flex flex-col gap-1.5 pt-1" aria-busy={pending}>
      <div className="flex items-center gap-3">
        <BellRing strokeWidth={1.75} className="size-4 text-fg-muted" />
        <Switch
          size="sm"
          checked={rule.enabled}
          disabled={pending}
          onCheckedChange={(enabled) => void save.run({ providerId, enabled })}
          label={t('limits.alert')}
          aria-label={t('limits.alertFor', { name })}
        />
        <Select
          size="sm"
          className="ml-auto w-24"
          value={String(rule.threshold)}
          disabled={!rule.enabled || pending}
          onValueChange={(value) => {
            const threshold = THRESHOLDS.find((step) => String(step) === value);
            if (threshold) void save.run({ providerId, threshold });
          }}
          options={THRESHOLDS.map((value) => ({ value: String(value), label: f.percent(value) }))}
          aria-label={t('limits.thresholdFor', { name })}
        />
      </div>
      {save.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(save.error.messageRef)}
        </p>
      ) : null}
    </div>
  );
}
