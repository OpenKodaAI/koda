import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { Link } from '@/design-system/primitives';
import { integrationHref } from '@/features/integrations';
import type { SourceLink } from './source-draft';

export interface KeyHintProps {
  source: SourceLink['source'];
  accountId: string;
  /** The account cannot be read at all without a key (R4662), not only less often. */
  required?: boolean;
}

/** What an API key of the account would change, and where to add one. */
export function KeyHint({ source, accountId, required = false }: KeyHintProps) {
  const { t } = useTranslation('settings');
  return (
    <p
      className="bg-sunken rounded-md p-3 text-xs text-fg-secondary"
      role={required ? 'alert' : undefined}
    >
      {t(required ? 'taskSources.keyRequired' : 'taskSources.needsKey')}{' '}
      <Link asChild>
        <RouterLink to={integrationHref(source, accountId)}>{t('taskSources.addKey')}</RouterLink>
      </Link>
    </p>
  );
}
