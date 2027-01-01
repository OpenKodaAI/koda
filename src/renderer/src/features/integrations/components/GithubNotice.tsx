import { useTranslation } from 'react-i18next';
export function GithubNotice() {
  const { t } = useTranslation('integrations');
  return (
    <span className="text-sm text-warning">
      {t('core.github')}{' '}
      <a
        className="underline"
        href="https://github.com/settings/applications"
        target="_blank"
        rel="noreferrer"
      >
        {t('core.manual')}
      </a>
    </span>
  );
}
