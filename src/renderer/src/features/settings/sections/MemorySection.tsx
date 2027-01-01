import { Sparkles, TextSearch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Progress } from '@/design-system/primitives';
import { useCommand, useQuery, type OutputOf } from '@/services';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { DownloadControl } from './LocalDownloads';
import { ProviderSearch } from './ProviderSearch';

type Status = OutputOf<'memory.embeddingStatus'>;
function IndexStatus({ status }: { status: Status }) {
  const { t } = useTranslation('settings');
  const { active, building } = status;
  const Now = active ? Sparkles : TextSearch;
  return (
    <div role="status" className="flex flex-col gap-1 text-xs text-fg-secondary">
      <span className="flex items-center gap-1.5">
        <Now aria-hidden strokeWidth={1.75} className="size-3.5 text-fg-muted" />
        {active ? t('memory.active', { model: active.model }) : t('memory.text')}
      </span>
      {building && (
        <>
          <span>
            {t('memory.building', {
              model: building.model,
              percent: Math.floor(building.progress * 100),
            })}
          </span>
          <Progress value={building.progress} aria-label={t('rows.searchMode.label')} />
        </>
      )}
      {building?.paused && (
        <span>{t(building.paused.reason === 'budget' ? 'memory.budget' : 'memory.paused')}</span>
      )}
    </div>
  );
}
function ModeControls({ status }: { status: Status }) {
  const { t } = useTranslation('settings');
  const command = useCommand('memory.setEmbeddingModel');
  const pending = command.state === 'pending';
  const current = status.building ?? status.active;
  const localAllowed =
    status.assets?.e5.ready && status.download === 'accepted' && current?.kind !== 'local';
  const change = async (kind: 'local' | 'none') => {
    await command.run({ kind });
  };
  return (
    <SettingRow
      id="searchMode"
      detail={<IndexStatus status={status} />}
      below={
        <>
          {command.state === 'error' && (
            <p role="alert" className="text-xs text-danger">
              {t('memory.rejected')}
            </p>
          )}
        </>
      }
    >
      {localAllowed && (
        <Button size="sm" disabled={pending} onClick={() => void change('local')}>
          {t('memory.local')}
        </Button>
      )}
      <Button
        size="sm"
        disabled={pending || (!current && status.download !== 'not-asked')}
        onClick={() => void change('none')}
      >
        {t(current ? 'memory.none' : 'memory.notNow')}
      </Button>
    </SettingRow>
  );
}
function Consolidation() {
  const { t } = useTranslation('settings');
  const settings = useQuery('settings.all', {});
  const value = settings.data?.workspace['memory.consolidation'];
  const command = useCommand('settings.set');
  return (
    <SettingRow
      id="consolidate"
      below={
        command.state === 'error' && (
          <p role="alert" className="text-xs text-danger">
            {t('memory.rejected')}
          </p>
        )
      }
    >
      {settings.status === 'ready' && typeof value === 'boolean' ? (
        <SettingSwitch
          rowId="consolidate"
          disabled={command.state === 'pending'}
          checked={value}
          onCheckedChange={(checked) =>
            void command.run({ key: 'memory.consolidation', value: checked })
          }
        />
      ) : (
        <QueryNotice query={settings} />
      )}
    </SettingRow>
  );
}
export function MemorySection() {
  const status = useQuery('memory.embeddingStatus', {});
  return (
    <>
      <SettingGroup id="memorySearch">
        {status.status === 'ready' && status.data ? (
          <ModeControls status={status.data} />
        ) : (
          <QueryNotice query={status} />
        )}
        <SettingRow id="localSearch">
          <DownloadControl kind="e5" />
        </SettingRow>
        {status.status === 'ready' && status.data && (
          <ProviderSearch status={status.data} refresh={status.refetch} />
        )}
      </SettingGroup>
      <SettingGroup id="reading">
        <SettingRow id="ocr">
          <DownloadControl kind="ocr" />
        </SettingRow>
        <Consolidation />
      </SettingGroup>
    </>
  );
}
