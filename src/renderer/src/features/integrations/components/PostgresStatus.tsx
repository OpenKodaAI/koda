import { useTranslation } from 'react-i18next';
import type { AccountView } from '@/services/integrations';

export function PostgresStatus({ postgres }: Pick<AccountView, 'postgres'>) {
  const { t } = useTranslation('integrations');
  if (!postgres) return null;
  const { tls, timeoutSeconds, roleCanWrite } = postgres;
  const role = roleCanWrite === null ? 'unknown' : roleCanWrite ? 'write' : 'read';
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary">
      <span className={tls === 'verify-full' ? undefined : 'text-warning'}>
        {t(`database.mode.${tls}`)}
      </span>
      <span>{t('database.duration', { seconds: timeoutSeconds })}</span>
      <span>{t(`database.role.${role}`)}</span>
    </div>
  );
}
