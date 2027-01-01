import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';

export interface SavedHintProps {
  visible: boolean;
}

/** A short-lived "Saved" tick next to a control that saves as you change it. */
export function SavedHint({ visible }: SavedHintProps) {
  const { t } = useTranslation('tasks');
  return (
    <span
      aria-live="polite"
      className={cn(
        'flex w-14 shrink-0 items-center justify-end gap-1 text-xs text-fg-muted transition-opacity duration-(--duration-base) ease-out',
        visible ? 'opacity-100' : 'opacity-0',
      )}
    >
      {visible ? (
        <>
          <Check strokeWidth={2} aria-hidden className="size-3.5 text-success" />
          {t('workflow.automations.saved')}
        </>
      ) : null}
    </span>
  );
}
