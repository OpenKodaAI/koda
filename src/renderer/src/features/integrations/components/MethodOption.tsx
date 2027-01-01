import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectMethod } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';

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
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name="method"
          value={index}
          checked={checked}
          disabled={!enabled}
          onChange={onSelect}
          aria-describedby={reason ? description : undefined}
        />
        <span>{t(`core.methods.${option.type}`)}</span>
        {fields.includes('applicationKey') ? <span>{t('core.applicationKey')}</span> : null}
        {option.type === 'authorize-token' && fields.includes('apiKey') ? (
          <span>{t('core.ownApiKey')}</span>
        ) : null}
      </label>
      {reason ? (
        <p id={description} className="text-xs text-fg-muted">
          {translateMessage(reason)}
        </p>
      ) : null}
    </div>
  );
}
