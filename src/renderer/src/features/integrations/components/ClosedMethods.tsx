import { useTranslation } from 'react-i18next';
import type { ConnectMethod } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useMethodLabel } from './MethodOption';

/** The ways in that do not work now, each with what is missing. None of them is a choice. */
export function ClosedMethods({ methods }: { methods: ConnectMethod[] }) {
  const { t } = useTranslation('integrations');
  const label = useMethodLabel();
  if (!methods.length) return null;
  return (
    <section className="flex flex-col gap-1.5 text-sm text-fg-muted">
      <h3>{t('core.closed')}</h3>
      <ul aria-label={t('core.closed')} className="flex flex-col gap-1">
        {methods.map((method, index) => (
          <li key={index}>
            <span className="text-fg-secondary">{label(method)}</span>
            {' · '}
            {translateMessage(
              (!method.available && method.reason) || {
                key: 'integrations.core.unavailableMethod',
              },
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
