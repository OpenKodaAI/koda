import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectMethod } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { cn } from '@/shared/lib/cn';

interface Props {
  option: ConnectMethod;
  index: number;
  enabled: boolean;
  checked: boolean;
  onSelect: () => void;
}

function methodReason(option: ConnectMethod, enabled: boolean) {
  if (option.reason && (enabled || !option.available)) return option.reason;
  if (!enabled) return { key: 'integrations.core.unavailableMethod' };
}

export function MethodOption({ option, index, enabled, checked, onSelect }: Props) {
  const { t } = useTranslation('integrations');
  const description = useId();
  const reason = methodReason(option, enabled);
  const fields = option.fields?.map((field) => field.name) ?? [];
  return (
    <div className="flex flex-col gap-1">
      <label
        className={cn(
          'flex min-h-11 items-center gap-2.5 rounded-xl px-3.5 text-base transition-colors duration-(--duration-fast)',
          checked ? 'bg-control text-fg' : 'text-fg-secondary',
          enabled ? 'cursor-pointer hover:bg-hover' : 'opacity-50',
        )}
      >
        <input
          type="radio"
          name="method"
          value={index}
          checked={checked}
          disabled={!enabled}
          onChange={onSelect}
          aria-describedby={reason ? description : undefined}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className="flex size-4 shrink-0 items-center justify-center rounded-full border border-fg-faint transition-colors duration-(--duration-fast) peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring"
        >
          {checked ? <span className="size-1.5 rounded-full bg-accent-fg" /> : null}
        </span>
        <span>{t(`core.methods.${option.type}`)}</span>
        {fields.includes('applicationKey') ? <span>{t('core.applicationKey')}</span> : null}
        {option.type === 'authorize-token' && fields.includes('apiKey') ? (
          <span>{t('core.ownApiKey')}</span>
        ) : null}
      </label>
      {reason ? (
        <p id={description} className="px-3.5 text-sm text-fg-muted">
          {translateMessage(reason)}
        </p>
      ) : null}
    </div>
  );
}
