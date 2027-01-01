import { CloudAlert, CloudCheck, CloudOff, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Button } from '@/design-system/primitives';
import { useCommand, type StatusSnapshotEntity } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { cn } from '@/shared/lib/cn';
import { groupJobs } from '../lib/sync-jobs';
import { PopoverSection } from './PopoverSection';
import { StatusItem } from './StatusItem';

export interface SyncItemProps {
  /** `none` never reaches here (the bar leaves the item out, L22 §9). */
  sync: Exclude<StatusSnapshotEntity['sync'], 'none'>;
  detail: StatusSnapshotEntity['syncDetail'];
  now: number;
  measure?: boolean;
}

/** What Koda keeps in step with other services, by kind; "Sync now" starts every job (L22 §5.6). */
export function SyncItem({ sync, detail, now, measure }: SyncItemProps) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const start = useCommand('status.syncNow');
  const { failing } = detail;
  const Icon =
    sync === 'offline'
      ? CloudOff
      : sync === 'syncing'
        ? RefreshCw
        : failing > 0
          ? CloudAlert
          : CloudCheck;
  const label = [
    t(`sync.state.${sync}`),
    ...(failing > 0 ? [t('sync.failing', { count: failing })] : []),
  ].join(', ');
  const ago = (iso: string) => dates.relative(iso, now);

  return (
    <StatusItem
      measure={measure}
      align="end"
      iconLabel={t('sync.label', { state: label })}
      popover={
        <PopoverSection
          title={t('sync.title')}
          meta={
            failing > 0 ? (
              <span className="text-xs text-danger tabular">
                {t('sync.failing', { count: failing })}
              </span>
            ) : undefined
          }
          className="flex flex-col gap-2"
          footer={
            <Button
              size="sm"
              variant="ghost"
              loading={start.state === 'pending' || sync === 'syncing'}
              icon={<RefreshCw strokeWidth={1.75} />}
              onClick={() => void start.run({})}
            >
              {t('sync.now')}
            </Button>
          }
        >
          <p className="flex items-center gap-2 text-xs text-fg-secondary">
            <Icon strokeWidth={1.75} className="size-3.5 text-fg-muted" />
            {t(`sync.state.${sync}`)}
            {detail.lastSuccessAt ? (
              <span className="ml-auto text-fg-muted tabular">
                {t('sync.last', { time: ago(detail.lastSuccessAt) })}
              </span>
            ) : null}
          </p>
          <ul className="flex flex-col gap-1 border-t border-line pt-2">
            {groupJobs(detail.jobs).map((group) => (
              <li key={group.kind} className="flex items-baseline gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate text-fg-secondary">
                  {t(`sync.kind.${group.kind}`, { defaultValue: group.kind })}
                </span>
                {group.state === 'idle' ? null : (
                  <span className={group.state === 'failing' ? 'text-danger' : 'text-fg-muted'}>
                    {group.state === 'failing'
                      ? t('sync.failing', { count: group.failing })
                      : t('sync.state.syncing')}
                  </span>
                )}
                <span className="text-fg-muted tabular">
                  {group.lastSuccessAt ? ago(group.lastSuccessAt) : t('sync.never')}
                </span>
              </li>
            ))}
          </ul>
          {start.error ? (
            <p role="alert" className="text-xs text-danger">
              {translateMessage(start.error.messageRef)}
            </p>
          ) : null}
        </PopoverSection>
      }
    >
      <Icon
        strokeWidth={1.75}
        className={cn(
          sync === 'syncing' && 'motion-safe:animate-spin',
          (sync === 'offline' || (sync === 'synced' && failing > 0)) && 'text-danger',
        )}
      />
    </StatusItem>
  );
}
