import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Dialog, Input } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { useSettingsStore } from '../lib/settings-store';
import { WipeHosts } from './hosts/WipeHosts';

/** Asks for a typed word before everything goes, and says what it cannot reach (L26 §5.6). */
export function DeleteAllData() {
  const { t } = useTranslation('settings');
  const wipe = useCommand('storage.wipe');
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [files, setFiles] = useState(false);
  const workspace = useSettingsStore((s) => s.workspaceFolder);
  const word = t('privacyData.word');
  const [ready, setReady] = useState(false);
  const busy = wipe.state === 'pending';
  const close = () => {
    if (busy) return;
    setOpen(false);
    setTyped('');
    setFiles(false);
  };
  const submit = async () => {
    if (typed !== word || busy || !ready) return;
    const result = await wipe.run({ confirm: 'delete-all', alsoWorkspaceFiles: files });
    if (result) close();
  };
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        {t('actions.deleteAll')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={t('confirm.deleteTitle')}
        description={t('confirm.deleteDescription')}
        footer={
          <>
            <Button variant="ghost" onClick={close} disabled={busy}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => void submit()}
              loading={busy}
              disabled={typed !== word || !ready}
            >
              {t('actions.deleteAll')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <WipeHosts onReady={setReady} />
          <Checkbox
            label={t('privacyData.deleteFiles', {
              folder: workspace || t('privacyData.workspace'),
            })}
            checked={files}
            disabled={busy}
            onCheckedChange={(value) => setFiles(value === true)}
          />
          <label className="flex flex-col gap-1 text-sm text-fg-secondary">
            {t('privacyData.typeToDelete', { word })}
            <Input
              autoComplete="off"
              spellCheck={false}
              value={typed}
              disabled={busy}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
        </div>
      </Dialog>
    </>
  );
}
