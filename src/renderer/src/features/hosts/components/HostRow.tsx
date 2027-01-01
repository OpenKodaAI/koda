import { ChevronRight, MoreHorizontal } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  Timestamp,
} from '@/design-system/primitives';
import type { HostDetailView, HostView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { translateMessage } from '@/shared/i18n/translate-message';
import { hostState, isMoving, type HostStep } from '../lib/state';
import { useHostLink } from '../hooks/use-host-actions';
import { HostDetails } from './HostDetails';
import { HostMark } from './HostDot';
import { HostNotice } from './HostNotice';
import { SandboxLabel } from './SandboxLabel';

export type HostAction = HostStep | 'archive' | 'forget';
export interface HostRowProps {
  host: HostView;
  onAction: (action: HostAction, host: HostView) => void;
  autonomy: (host: HostDetailView) => ReactNode;
}

/** One host over SSH: what it is, how it is doing, and what can be done with it. */
export function HostRow({ host, onAction, autonomy }: HostRowProps) {
  const { t } = useTranslation('hosts');
  const id = useId();
  const [open, setOpen] = useState(false);
  const link = useHostLink(host);
  const state = hostState(host);
  const up = state === 'online';
  const working = link.pending || isMoving(state);
  return (
    <li data-host={host.id} aria-labelledby={id} className="@container flex flex-col gap-2 py-3">
      <div className="flex flex-col items-start gap-2 @md:flex-row @md:items-center @md:gap-4">
        {/* The whole left side opens the details; its words stay text for a screen reader. */}
        <div className="group relative -mx-2 flex w-full min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1">
          <HostMark host={host} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2 text-sm text-fg">
              <span id={id} className="truncate">
                {host.name}
              </span>
              <span className="shrink-0 text-xs text-fg-muted">{t(`state.${state}`)}</span>
              <button
                type="button"
                aria-expanded={open}
                aria-label={t('detailsOf', { name: host.name })}
                onClick={() => setOpen(!open)}
                className="shrink-0 text-fg-muted outline-none group-hover:text-fg after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:outline-ring"
              >
                <ChevronRight
                  aria-hidden
                  strokeWidth={1.75}
                  className={cn(
                    'size-3.5 transition-transform duration-(--duration-base)',
                    open && 'rotate-90',
                  )}
                />
              </button>
            </span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs wrap-anywhere text-fg-muted">
              <span>
                {host.address ?? t('addressFromConfig')}
                {host.platform === 'windows' ? ` · ${t('platform.windows')}` : null}
              </span>
              <SandboxLabel sandbox={host.sandbox} />
              {!up && host.lastSeenAt ? (
                <span>
                  {t('lastSeen')} <Timestamp date={host.lastSeenAt} />
                </span>
              ) : null}
              {host.activeRuns ? <span>{t('activeRuns', { count: host.activeRuns })}</span> : null}
            </span>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {up || working ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={t(up ? 'disconnectOf' : 'cancelOf', { name: host.name })}
              onClick={link.disconnect}
            >
              {t(up ? 'disconnect' : 'common:actions.cancel')}
            </Button>
          ) : state === 'blocked' ? null : (
            <Button
              size="sm"
              variant="secondary"
              aria-label={t('connectOf', { name: host.name })}
              onClick={link.connect}
            >
              {t('connect')}
            </Button>
          )}
          <Menu
            align="end"
            trigger={
              <IconButton size="sm" label={t('menuOf', { name: host.name })}>
                <MoreHorizontal strokeWidth={1.75} />
              </IconButton>
            }
          >
            <MenuItem onSelect={() => onAction('edit', host)}>{t('edit')}</MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => onAction('archive', host)}>{t('archive')}</MenuItem>
            <MenuItem tone="danger" onSelect={() => onAction('forget', host)}>
              {t('forget')}
            </MenuItem>
          </Menu>
        </div>
      </div>
      <HostNotice
        host={host}
        onStep={(step) => (step === 'later' ? link.disconnect() : onAction(step, host))}
      />
      {link.error && !host.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage({ key: link.error })}
        </p>
      ) : null}
      {open ? <HostDetails host={host} autonomy={autonomy} /> : null}
    </li>
  );
}
