import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, CodeText, Dialog } from '@/design-system/primitives';
import { useCommand, type OutputOf } from '@/services';
import { SettingRow } from '../../components/SettingRow';
import { useDialogTrigger } from '../../lib/use-dialog-trigger';

type Saved = OutputOf<'app.exportDiagnostics'>['value'];
const PARTS = ['about', 'speed', 'logs'] as const;

/** A copy for a bug report. A person saves it and gives it away: Koda sends it nowhere (L29 §5.9.1). */
export function ExportDiagnostics() {
  const { t } = useTranslation('settings');
  const command = useCommand('app.exportDiagnostics');
  const [open, setOpen] = useState(false);
  const [dumps, setDumps] = useState(false);
  const [saved, setSaved] = useState<Saved>();
  const trigger = useDialogTrigger(open);
  const busy = command.state === 'pending';
  const close = () => {
    if (busy) return;
    setOpen(false);
    setSaved(undefined);
    setDumps(false);
  };
  const run = async () =>
    setSaved(await command.run({ destination: { pick: true }, includeCrashDumps: dumps }));
  return (
    <SettingRow id="exportDiagnostics">
      <Button ref={trigger} onClick={() => setOpen(true)}>
        {t('diagnostics.open')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={close}
        busy={busy}
        title={t(saved ? 'diagnostics.saved' : 'diagnostics.title')}
        description={saved ? undefined : t('diagnostics.text')}
        closeLabel={t('common:actions.close')}
        footer={
          saved ? (
            <Button variant="primary" onClick={close}>
              {t('common:actions.close')}
            </Button>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={close}>
                {t('common:actions.cancel')}
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void run()}>
                {t('diagnostics.choose')}
              </Button>
            </>
          )
        }
      >
        {saved ? (
          <div role="status" className="flex flex-col gap-3 text-fg-secondary">
            <CodeText className="self-start break-all">{saved.path}</CodeText>
            <ul className="flex list-disc flex-col gap-0.5 pl-4 font-mono text-xs">
              {saved.files.map((name) => (
                <li key={name} className="break-all">
                  {name}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="flex flex-col gap-4 text-fg-secondary">
            <ul className="flex list-disc flex-col gap-1 pl-4">
              {PARTS.map((part) => (
                <li key={part}>{t(`diagnostics.parts.${part}`)}</li>
              ))}
            </ul>
            <Checkbox
              label={t('diagnostics.dumps')}
              description={t('diagnostics.dumpsRisk')}
              checked={dumps}
              disabled={busy}
              onCheckedChange={(value) => setDumps(value === true)}
            />
          </div>
        )}
      </Dialog>
    </SettingRow>
  );
}
