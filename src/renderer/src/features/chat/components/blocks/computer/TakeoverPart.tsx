import { Check, MousePointer2 } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { TakeoverView } from '@/features/computer';
import { hostState, useHostName, useRemoteHost } from '@/features/hosts';
import { Button } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { ComputerBlockData } from './ComputerBlock';

export interface TakeoverPartProps {
  sessionId: string;
  takeover: NonNullable<ComputerBlockData['takeover']>;
  agent: string;
  /** The host that has the page. Without one it is a page of this computer. */
  hostId: string | undefined;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Stop, beside the other two: above the page, so that it never leaves the screen for it. */
  children: ReactNode;
}

/**
 * The agent asked the person to act in the page (L23 §5.8). The words of the agent and the address
 * are text of somebody else, so they are shown as they are. "I'm done" is outside the page. What a
 * host says is open there is its word: this computer cannot look (§5.11).
 */
export function TakeoverPart({
  sessionId,
  takeover,
  agent,
  hostId,
  open,
  onOpen,
  children,
}: TakeoverPartProps) {
  const { t } = useTranslation('computer');
  const dates = useDates();
  const done = useCommand('computer.takeover.done');
  const doneRef = useRef<HTMLButtonElement>(null);
  const { reasonKey, reason, url, expiresAt } = takeover;
  const host = useHostName()(hostId);
  const remote = useRemoteHost(hostId);
  const away = remote !== undefined && hostState(remote) !== 'online';
  return (
    <div className="flex w-full flex-col items-start gap-3">
      <div className="flex w-full min-w-0 flex-col gap-1 text-sm">
        <h3 className="font-medium text-fg">
          {translateMessage({ key: reasonKey, params: { agent } })}
        </h3>
        {reason ? <p className="wrap-anywhere text-fg-secondary">“{reason}”</p> : null}
        {hostId ? <p className="text-xs text-fg-muted">{t('takeover.reports', { host })}</p> : null}
        <p className="font-mono text-xs wrap-anywhere text-fg-muted">
          {url ?? <span className="font-sans">{t('live.addressUnknown')}</span>}
        </p>
        <p className="text-xs text-fg-muted">
          {t('takeover.until', { time: dates.time(expiresAt) })}
        </p>
        <p role="status" className="text-xs text-warning empty:hidden">
          {away ? t('takeover.reconnecting', { host }) : null}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          icon={<MousePointer2 strokeWidth={1.75} />}
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          {t(open ? 'takeover.close' : 'takeover.open')}
        </Button>
        <Button
          ref={doneRef}
          size="sm"
          variant="primary"
          icon={<Check strokeWidth={1.75} />}
          loading={done.state === 'pending'}
          onClick={() => void done.run({ computerSessionId: sessionId as `cus_${string}` })}
        >
          {t('takeover.done')}
        </Button>
        {children}
      </div>
      {open ? (
        <div className="w-full">
          <TakeoverView sessionId={sessionId} doneRef={doneRef} />
        </div>
      ) : null}
    </div>
  );
}
