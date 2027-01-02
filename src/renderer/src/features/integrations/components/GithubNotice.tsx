import { useTranslation } from 'react-i18next';
import { Link } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

interface Props {
  /** Said before the sign-in, where nothing is wrong yet, and not at the disconnect. */
  ahead?: boolean;
}

/** Koda cannot take a token of an OAuth app back at GitHub, so the person does (L16 §5.2). */
export function GithubNotice({ ahead = false }: Props) {
  const { t } = useTranslation('integrations');
  return (
    <span className={cn('text-sm', ahead ? 'text-fg-muted' : 'text-warning')}>
      {t(ahead ? 'core.githubAhead' : 'core.github')}{' '}
      <Link href="https://github.com/settings/applications" external variant="muted">
        {t('core.manual')}
      </Link>
    </span>
  );
}
