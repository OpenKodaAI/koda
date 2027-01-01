import { useTranslation } from 'react-i18next';
import type { HostDetailView } from '@/services';
import { hostState } from '../lib/state';
import { useHosts } from '../hooks/use-hosts';
import { HostDot } from './HostDot';
import { HostNotice } from './HostNotice';

/**
 * The hosts between this computer and the host, in their order. One that comes from the user's SSH
 * file has no row of its own, so this is where its state is and where it can be answered (R5563).
 */
export function HostWay({ ids }: { ids: NonNullable<HostDetailView['jumpHostIds']> }) {
  const { t } = useTranslation('hosts');
  const { all } = useHosts();
  const way = ids.flatMap((id) => all?.find((host) => host.id === id) ?? []);
  if (way.length === 0) return null;
  return (
    <section aria-label={t('way')} className="flex flex-col gap-2">
      <h4 className="text-xs font-medium text-fg-secondary">{t('way')}</h4>
      <ol className="flex flex-col gap-2">
        {way.map((host) => (
          <li key={host.id} aria-label={host.name} className="flex flex-col gap-1.5">
            <p className="flex min-w-0 items-center gap-2 text-xs text-fg">
              <HostDot host={host} />
              <span className="truncate">{host.name}</span>
              <span className="shrink-0 text-fg-muted">{t(`state.${hostState(host)}`)}</span>
              {host.hidden ? <span className="text-fg-muted">{t('addressFromConfig')}</span> : null}
            </p>
            <HostNotice host={host} />
          </li>
        ))}
      </ol>
    </section>
  );
}
