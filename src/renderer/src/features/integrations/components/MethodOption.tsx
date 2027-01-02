import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectMethod } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { cn } from '@/shared/lib/cn';

interface Props {
  option: ConnectMethod;
  index: number;
  checked: boolean;
  onSelect: () => void;
}

export function useMethodLabel() {
  const { t } = useTranslation('integrations');
  return ({ type, fields }: ConnectMethod) => {
    const label = t(`core.methods.${type}`);
    return fields?.some(({ name }) => name === 'applicationKey')
      ? label + ' ' + t('core.applicationKey')
      : label;
  };
}

/** One way in that works. The ones that do not are in `ClosedMethods`. */
export function MethodOption({ option, index, checked, onSelect }: Props) {
  const label = useMethodLabel();
  const description = useId();
  return (
    <div className="flex flex-col gap-1">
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
          aria-describedby={option.reason ? description : undefined}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className="flex size-4 shrink-0 items-center justify-center rounded-full border border-fg-faint transition-colors duration-(--duration-fast) peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring"
        >
          {checked ? <span className="size-1.5 rounded-full bg-accent-fg" /> : null}
        </span>
        <span>{label(option)}</span>
      </label>
      {option.reason ? (
        <p id={description} className="px-3.5 text-sm text-fg-muted">
          {translateMessage(option.reason)}
        </p>
      ) : null}
    </div>
  );
}
