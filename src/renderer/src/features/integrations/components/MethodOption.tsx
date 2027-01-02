import { useTranslation } from 'react-i18next';
import type { ConnectMethod } from '@/services/integrations';
import { cn } from '@/shared/lib/cn';

interface Props {
  option: ConnectMethod;
  index: number;
  checked: boolean;
  onSelect: () => void;
}

export function MethodOption({ option, index, checked, onSelect }: Props) {
  const { t } = useTranslation('integrations');
  const fields = option.fields?.map((field) => field.name) ?? [];
  return (
    <label
      className={cn(
        'flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl px-3.5 text-base transition-colors duration-(--duration-fast) hover:bg-hover',
        checked ? 'bg-control text-fg' : 'text-fg-secondary',
      )}
    >
      <input
        type="radio"
        name="method"
        value={index}
        checked={checked}
        onChange={onSelect}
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
  );
}
