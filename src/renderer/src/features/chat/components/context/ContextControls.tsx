import { Eraser, ListCollapse } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useId, useState } from 'react';
import { Button, Select, Switch, type SelectOption } from '@/design-system/primitives';
import type { AutoCompactSetting, ContextUsage } from '@/domain';
import { autoCompactChoices, compactThreshold, formatTokenCount } from '../../lib/context-usage';

export interface ContextControlsProps {
  usage: ContextUsage;
  onAutoCompactChange?: (value: AutoCompactSetting) => void;
  onCompact?: () => void;
  onClear?: () => void;
  /** Disables "Compact now" when there is little to summarise. */
  canCompact?: boolean;
}

const toValue = (setting: AutoCompactSetting) => String(setting);
const fromValue = (value: string): AutoCompactSetting =>
  value === 'auto' || value === 'off' ? value : Number(value);

/** Auto-compact setting with its one-line hint, then the quiet actions. */
export function ContextControls({
  usage,
  onAutoCompactChange,
  onCompact,
  onClear,
  canCompact = true,
}: ContextControlsProps) {
  const { t, i18n } = useTranslation('chat');
  const switchId = useId();
  const current = usage.autoCompactAt;
  const on = current !== 'off';
  // The threshold to return to when the switch goes back on.
  const [last, setLast] = useState<AutoCompactSetting>(on ? current : 'auto');
  const thresholds = autoCompactChoices.filter((choice) => choice !== 'off');
  const choices =
    !on || thresholds.some((choice) => choice === current) ? thresholds : [...thresholds, current];

  const optionLabel = (setting: AutoCompactSetting) => {
    if (setting === 'off') return t('context.autoCompact.off');
    const tokens = formatTokenCount(
      compactThreshold({ ...usage, autoCompactAt: setting }) ?? 0,
      i18n.language,
    );
    if (setting === 'auto') return t('context.autoCompact.auto', { tokens });
    return t('context.autoCompact.share', { percent: `${Math.round(setting * 100)}%`, tokens });
  };
  const options: SelectOption[] = choices.map((choice) => ({
    value: toValue(choice),
    label: optionLabel(choice),
  }));
  const hint =
    current === 'auto'
      ? t('context.autoCompact.hintAuto')
      : current === 'off'
        ? t('context.autoCompact.hintOff')
        : t('context.autoCompact.hintShare');

  return (
    <div className="flex flex-col gap-3">
      {onAutoCompactChange ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex h-control-sm items-center justify-between gap-3">
            <label htmlFor={switchId} className="text-sm text-fg-secondary">
              {t('context.autoCompact.switch')}
            </label>
            <Switch
              id={switchId}
              size="sm"
              checked={on}
              onCheckedChange={(checked) => onAutoCompactChange(checked ? last : 'off')}
            />
          </div>
          {on ? (
            <div className="flex items-center justify-between gap-3">
              <span aria-hidden className="text-sm text-fg-secondary">
                {t('context.autoCompact.label')}
              </span>
              <Select
                size="sm"
                value={toValue(current)}
                onValueChange={(value) => {
                  const next = fromValue(value);
                  setLast(next);
                  onAutoCompactChange(next);
                }}
                options={options}
                aria-label={t('context.autoCompact.label')}
                className="w-auto min-w-32"
              />
            </div>
          ) : null}
          <p className="text-xs text-fg-muted">{hint}</p>
        </div>
      ) : null}
      {onCompact || onClear ? (
        <div className="-mx-2 flex items-center gap-1">
          {onCompact ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<ListCollapse strokeWidth={1.75} />}
              onClick={onCompact}
              disabled={!canCompact}
            >
              {t('context.compactNow')}
            </Button>
          ) : null}
          {onClear ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<Eraser strokeWidth={1.75} />}
              onClick={onClear}
            >
              {t('context.clear')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
