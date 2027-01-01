import { useTranslation } from 'react-i18next';
import type { HostOwedView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { CopyCommand } from './CopyCommand';

const REASONS = ['not_ours', 'denied', 'running', 'read_only'] as const;

/** Why Koda is still on a host, and what only an administrator there can take back (§5.23). */
export function CleanupFacts({ owed }: { owed: HostOwedView }) {
  const { t } = useTranslation('hosts');
  const { cleanupError: stop, adminUndo, name } = owed;
  const reason = REASONS.find((one) => one === stop?.reason);
  if (!stop && !adminUndo) return null;
  return (
    <div className="flex w-full flex-col items-start gap-2 text-xs">
      {stop ? (
        <p role="status" className="text-warning">
          {t('cleanup.stopped')}{' '}
          {stop.step ? t(`cleanup.${stop.step}`) : translateMessage({ key: stop.code })}
          {reason ? ` ${t(`cleanup.reason.${reason}`)}` : null}
        </p>
      ) : null}
      {adminUndo ? (
        <>
          <p className="text-fg-muted">{t('cleanup.undo', { name })}</p>
          <CopyCommand>{adminUndo}</CopyCommand>
        </>
      ) : null}
    </div>
  );
}
