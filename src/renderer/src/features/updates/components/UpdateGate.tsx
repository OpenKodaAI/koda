import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '@/design-system/primitives';
import { restartToUpdate } from '../lib/install';
import { useUpdates } from '../lib/store';

/** "Restart to update" while agents work (L01 §5.5, L29 §5.5). */
export function UpdateGate() {
  const { t } = useTranslation('updates');
  const gate = useUpdates((store) => store.gate);
  const update = useUpdates((store) => store.update);
  const set = useUpdates((store) => store.set);
  const [busy, setBusy] = useState(false);
  const close = () => set({ gate: undefined });
  const force = async () => {
    setBusy(true);
    await restartToUpdate('force');
    setBusy(false);
  };
  const wait = () =>
    set({ gate: undefined, ...(update?.state === 'ready' ? { waiting: update.version } : {}) });
  return (
    <Dialog
      open={gate !== undefined}
      onOpenChange={() => (busy ? undefined : close())}
      busy={busy}
      size="md"
      hideClose
      title={gate ? t('gate.title', { count: gate }) : t('gate.title_unknown')}
      description={t('gate.text')}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t('gate.cancel')}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={wait}>
            {t('gate.idle')}
          </Button>
          <Button variant="danger" loading={busy} onClick={() => void force()}>
            {t('gate.force')}
          </Button>
        </div>
      }
    />
  );
}
