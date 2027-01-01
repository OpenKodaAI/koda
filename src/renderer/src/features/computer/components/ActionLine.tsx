import { useTranslation } from 'react-i18next';
import { Timestamp } from '@/design-system/primitives';
import type { ComputerSession } from '@/services';
import { useLastAction } from '../hooks/use-last-action';

/** What the session did last and where it is, in words. A picture needs them for a screen reader. */
export function ActionLine({ session }: { session: ComputerSession }) {
  const { t } = useTranslation('computer');
  const last = useLastAction(session.id);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-fg-secondary">
      <dt className="text-fg-muted">{t('live.state')}</dt>
      <dd>{t(`state.${session.state}`)}</dd>
      <dt className="text-fg-muted">{t('live.lastAction')}</dt>
      <dd className="min-w-0">
        {last ? (
          <>
            {t(`class.${last.class}`)}{' '}
            <span className="font-mono text-fg-muted">{last.action}</span>
            {last.result === 'ok' ? null : ` · ${t(`result.${last.result}`)}`} ·{' '}
            <Timestamp date={last.at} />
          </>
        ) : (
          t(session.actionCount === 0 ? 'live.noAction' : 'live.unknown')
        )}
      </dd>
      {session.kind === 'browser' ? (
        <>
          <dt className="text-fg-muted">{t('live.address')}</dt>
          <dd className="min-w-0 font-mono wrap-anywhere">
            {session.url ?? <span className="font-sans">{t('live.addressUnknown')}</span>}
          </dd>
        </>
      ) : null}
    </dl>
  );
}
