import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog, toast } from '@/design-system/primitives';
import { usePreferences } from '@/shared/preferences';
import { useSettingsStore } from '../lib/settings-store';

/** The way back to the defaults of every setting, asked once more. */
export function RestoreDefaults() {
  const { t } = useTranslation('settings');
  const [confirm, setConfirm] = useState(false);

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        icon={<RotateCcw strokeWidth={1.75} className="size-4" />}
        onClick={() => setConfirm(true)}
      >
        {t('panel.reset')}
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('panel.resetTitle')}
        description={t('panel.resetDescription')}
        confirmLabel={t('panel.reset')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={() => {
          useSettingsStore.getState().reset();
          usePreferences.getState().reset();
          toast({ title: t('toasts.reset'), tone: 'success' });
        }}
      />
    </>
  );
}
