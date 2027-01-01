import { Heart } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import logo from '@/assets/koda.svg';
import { Skeleton } from '@/design-system/primitives';
import { useCoreInfo, useQuery } from '@/services';
import { REPOSITORY } from '@/shared/lib/repository';
import { useSettingsSearch } from '../lib/search-context';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { ExternalLink } from '../components/ExternalLink';
import { BuildRows } from './about/BuildRows';
import { NoticesRow } from './about/NoticesRow';
import { UpdateRows } from './about/UpdateRows';

export function AboutSection() {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  const status = useQuery('status.snapshot', {});
  const core = useCoreInfo();
  const version = (core.status === 'ready' && core.info.coreVersion) || status.data?.version;

  return (
    <>
      {search.matches === null ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-line bg-surface px-6 py-8 text-center">
          <img src={logo} alt="" className="size-20" />
          <div className="flex flex-col gap-1">
            <h3 className="text-2xl font-semibold tracking-tight text-fg">Koda</h3>
            <p className="text-sm text-fg-muted">{t('common:app.tagline')}</p>
          </div>
          {core.status === 'ready' ? (
            <span
              data-testid="core-info"
              className="rounded-full border border-line px-2.5 py-0.5 font-mono text-xs text-fg-secondary"
            >
              {t('about.coreVersion', {
                version: core.info.coreVersion,
                contract: core.info.contractVersion,
              })}
            </span>
          ) : core.status === 'error' ? (
            <span className="font-mono text-xs text-fg-muted">{t('about.coreUnavailable')}</span>
          ) : core.status === 'unavailable' && status.data ? (
            <span className="rounded-full border border-line px-2.5 py-0.5 font-mono text-xs text-fg-secondary">
              {t('about.version', { version: status.data.version })}
            </span>
          ) : (
            <Skeleton className="h-5 w-24" />
          )}
          <p className="flex items-center gap-1.5 text-xs text-fg-muted">
            <Heart strokeWidth={1.75} className="size-3.5 text-danger" />
            {t('about.openSource')}
          </p>
        </div>
      ) : null}

      <SettingGroup id="updates">
        <UpdateRows version={version ?? ''} />
        <BuildRows />
        <SettingRow id="changelog">
          <ExternalLink href={`${REPOSITORY}/releases`} label={t('actions.open')} />
        </SettingRow>
        <SettingRow id="licenses">
          <ExternalLink href={`${REPOSITORY}/blob/main/LICENSE`} label={t('actions.view')} />
        </SettingRow>
        <NoticesRow />
        <SettingRow id="github">
          <ExternalLink href={REPOSITORY} label={new URL(REPOSITORY).pathname.slice(1)} />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
