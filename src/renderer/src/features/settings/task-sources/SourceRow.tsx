import { Ellipsis, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { BrandIcon } from '@/design-system/brands';
import {
  Badge,
  IconButton,
  Link,
  Menu,
  MenuItem,
  MenuSeparator,
  Timestamp,
} from '@/design-system/primitives';
import { integrationHref } from '@/features/integrations';
import { canSyncNow, type SourceLink } from './source-draft';
import { SERVICE, type TrackerAccount } from './use-trackers';

export interface SourceRowProps {
  link: SourceLink;
  account: TrackerAccount | undefined;
  onEdit: () => void;
  onPause: (paused: boolean) => void;
  onSync: () => void;
  onRemove: () => void;
}

const icon = { strokeWidth: 1.75 } as const;

/** One linked team or project: what comes in, what goes out, and why it stopped. */
export function SourceRow({ link, account, onEdit, onPause, onSync, onRemove }: SourceRowProps) {
  const { t } = useTranslation('settings');
  const name = link.scopeName;
  const facts: ReactNode[] = [
    account?.name ?? t('taskSources.unknownAccount'),
    t(`taskSources.direction.${link.twoWay ? 'two' : 'one'}`),
    t(`taskSources.import.${link.importMode}`),
    link.lastSyncedAt ? (
      <>
        {t('taskSources.synced')} <Timestamp date={link.lastSyncedAt} />
      </>
    ) : (
      t('taskSources.neverSynced')
    ),
  ];
  const waiting = [
    link.pendingPushes ? t('taskSources.pending', { count: link.pendingPushes }) : undefined,
    link.conflicts ? t('taskSources.conflicts', { count: link.conflicts }) : undefined,
  ].filter((text) => text !== undefined);

  return (
    <div className="flex items-start gap-3 py-3" data-source={link.id}>
      <span className="flex h-5 shrink-0 items-center text-fg">
        <BrandIcon brand={link.source} size={16} label={SERVICE[link.source]} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onEdit}
            aria-label={t('taskSources.edit', { name })}
            className="min-w-0 truncate rounded-sm text-left text-sm text-fg outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {name}
          </button>
          <Badge
            size="sm"
            tone={link.state === 'active' ? 'neutral' : 'warning'}
            dot={link.state !== 'active'}
          >
            {t(`taskSources.state.${link.state}`)}
          </Badge>
        </div>
        <p className="text-xs text-fg-muted">
          {facts.map((fact, index) => (
            <span key={index}>
              {index ? ' · ' : null}
              {fact}
            </span>
          ))}
        </p>
        {waiting.length ? <p className="text-xs text-fg-secondary">{waiting.join(' · ')}</p> : null}
        {link.pausedReason && link.state !== 'active' ? (
          <p className="text-xs text-fg-secondary">
            {t(`taskSources.reason.${link.pausedReason}`)}{' '}
            {link.pausedReason === 'account' || link.pausedReason === 'scope_missing' ? (
              <Link asChild>
                <RouterLink to={integrationHref(link.source, link.accountId)}>
                  {t('taskSources.openIntegrations')}
                </RouterLink>
              </Link>
            ) : null}
          </p>
        ) : null}
      </div>
      <Menu
        align="end"
        trigger={
          <IconButton label={t('taskSources.menu', { name })} size="sm">
            <Ellipsis {...icon} />
          </IconButton>
        }
      >
        {canSyncNow(link) ? (
          <MenuItem icon={<RefreshCw {...icon} />} onSelect={onSync}>
            {t('taskSources.syncNow')}
          </MenuItem>
        ) : null}
        {link.state === 'active' ? (
          <MenuItem icon={<Pause {...icon} />} onSelect={() => onPause(true)}>
            {t('taskSources.pause')}
          </MenuItem>
        ) : null}
        {link.state === 'paused' ? (
          <MenuItem icon={<Play {...icon} />} onSelect={() => onPause(false)}>
            {t('taskSources.resume')}
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem tone="danger" icon={<Trash2 {...icon} />} onSelect={onRemove}>
          {t('taskSources.remove')}
        </MenuItem>
      </Menu>
    </div>
  );
}
