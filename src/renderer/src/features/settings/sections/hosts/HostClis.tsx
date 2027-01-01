import { useTranslation } from 'react-i18next';
import { RuntimeList } from '@/features/providers';
import type { HostDetailView } from '@/services';

/** The agent CLIs of one host and their logins there (L24b §9, L05 §9). */
export function HostClis({ host }: { host: HostDetailView }) {
  const { t } = useTranslation('hosts');
  const away = host.linkState !== 'online';
  return (
    <section aria-label={t('clis.title')} className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-fg">{t('clis.title')}</h4>
      <p className="text-xs text-fg-muted">{t('clis.hint')}</p>
      <RuntimeList hostId={host.id as `hst_${string}`} away={away} />
      {away ? <p className="text-xs text-fg-muted">{t('core.connectFirst')}</p> : null}
    </section>
  );
}
