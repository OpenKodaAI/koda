import { useTranslation } from 'react-i18next';
import { BrandTile } from './BrandTile';
import { KodaLink } from './KodaLink';

export interface ConnectingStepProps {
  name: string;
  brand: string;
  state?: 'opening-browser' | 'awaiting-user' | 'exchanging' | 'probing-identity';
}

/** Step 2: waiting on the provider. */
export function ConnectingStep({ name, brand, state }: ConnectingStepProps) {
  const { t } = useTranslation('integrations');
  return (
    <div className="flex flex-col items-center gap-4 py-6 text-center" aria-live="polite">
      <KodaLink active>
        <BrandTile brand={brand} size="xl" />
      </KodaLink>
      <div className="flex flex-col items-center gap-1">
        <p className="flex items-center gap-2 text-base font-medium">
          {t('connect.waiting', { name })}
        </p>
        <p className="text-sm text-fg-muted">
          {t(
            state === 'awaiting-user'
              ? 'connect.waitingHint'
              : state === 'probing-identity'
                ? 'core.identity'
                : 'core.pending',
            { name },
          )}
        </p>
      </div>
    </div>
  );
}
