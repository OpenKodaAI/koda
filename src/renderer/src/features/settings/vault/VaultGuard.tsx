import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '@/design-system/primitives';
import { useDataLayer, useQuery } from '@/services';
import { closedState, UnlockVault, type ClosedVault } from './UnlockVault';

/**
 * A closed vault holds the runs that need a key and refuses every widening of a permission (L03
 * §4.1), so the window asks for it by itself: at once when it can be opened, and after "Later" with
 * a line that stays. A paired phone never opens it.
 */
export function VaultGuard() {
  return useDataLayer().target === 'pwa' ? null : <LocalGuard />;
}

function LocalGuard() {
  const { t } = useTranslation('settings');
  const status = useQuery('vault.status', {});
  const state = closedState(status.data);
  const [shown, setShown] = useState<ClosedVault | 'none'>();
  if (!status.data || state === undefined) return null;
  // Where no key exists yet nothing is lost, so the line alone asks.
  const open = shown === undefined ? state !== 'unavailable' : shown === state;
  return (
    <>
      <div
        role="status"
        className="flex shrink-0 flex-wrap items-center gap-2 bg-warning-soft px-3 py-1.5 text-xs text-fg"
      >
        <KeyRound strokeWidth={1.75} className="size-3.5 shrink-0 text-warning" aria-hidden />
        <span className="min-w-0 flex-1">{t(`vault.line.${state}`)}</span>
        <Button size="xs" variant="secondary" onClick={() => setShown(state)}>
          {t(`vault.open.${state}`)}
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => setShown(next ? state : 'none')}
        title={t(`vault.title.${state}`)}
        description={t(`vault.about.${state}`)}
        closeLabel={t('common:actions.close')}
        footer={
          <Button variant="ghost" onClick={() => setShown('none')}>
            {t('vault.later')}
          </Button>
        }
      >
        <UnlockVault status={status.data} />
      </Dialog>
    </>
  );
}
