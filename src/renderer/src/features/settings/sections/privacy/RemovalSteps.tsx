import { Check, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { OutputOf } from '@/services';

type Steps = OutputOf<'app.prepareRemoval'>['value']['steps'];

/** How each step went, and what is left for the person to do. */
export function RemovalSteps({ steps }: { steps: Steps }) {
  const { t } = useTranslation('settings');
  const whole = steps.every(({ ok }) => ok);
  const wiped = steps.some(({ key, ok }) => key === 'data' && ok);
  return (
    <div role="status" className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {steps.map(({ key, ok }) => (
          <li key={key} className="flex items-start gap-2">
            <span className="flex h-5 items-center" aria-hidden>
              {ok ? (
                <Check strokeWidth={1.75} className="size-4 text-success" />
              ) : (
                <X strokeWidth={1.75} className="size-4 text-danger" />
              )}
            </span>
            {t(`removal.steps.${key}.${ok ? 'done' : 'failed'}`)}
          </li>
        ))}
      </ul>
      {wiped || whole ? (
        <p className="text-fg">{t(wiped ? 'removal.nextNew' : 'removal.next')}</p>
      ) : null}
    </div>
  );
}
