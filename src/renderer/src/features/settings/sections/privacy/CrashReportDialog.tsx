import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, ScrollArea } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { QueryNotice } from '../../components/QueryNotice';

/** The rows of the table of L29 §5.9.2. */
const PARTS = ['error', 'native', 'process', 'version', 'system', 'when'] as const;

/** Each line of an envelope is JSON of its own. Nothing is left out here. */
function readable(envelope: string): string {
  try {
    const lines = envelope.split('\n').filter((line) => line !== '');
    return lines.map((line) => JSON.stringify(JSON.parse(line), null, 2)).join('\n');
  } catch {
    return envelope;
  }
}

export interface CrashReportDialogProps {
  open: boolean;
  onClose: () => void;
  /** Present when the person turns the reports on: they read this first. */
  onTurnOn: (() => Promise<boolean>) | undefined;
}

/** What is sent, what is never sent, and a whole report as an example (L29 §5.9.2). */
export function CrashReportDialog({ open, onClose, onTurnOn }: CrashReportDialogProps) {
  const { t } = useTranslation('settings');
  const [busy, setBusy] = useState(false);
  const turnOn = async () => {
    setBusy(true);
    if (await onTurnOn?.()) onClose();
    setBusy(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onClose}
      busy={busy}
      size="lg"
      title={t(onTurnOn ? 'crash.turnOnTitle' : 'crash.whatTitle')}
      description={t('crash.whatText')}
      closeLabel={t('common:actions.close')}
      footer={
        onTurnOn ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void turnOn()}>
              {t('crash.turnOn')}
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            {t('common:actions.close')}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-4 text-fg-secondary">
        <ul className="flex list-disc flex-col gap-1 pl-4">
          {PARTS.map((part) => (
            <li key={part}>{t(`crash.parts.${part}`)}</li>
          ))}
        </ul>
        <p className="text-fg">{t('crash.never')}</p>
        <p>{t('crash.ip')}</p>
        <Example />
      </div>
    </Dialog>
  );
}

function Example() {
  const { t } = useTranslation('settings');
  const id = useId();
  const example = useQuery('app.previewCrashEnvelope', {});
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3 id={id} className="text-sm font-medium text-fg">
        {t('crash.example')}
      </h3>
      <p className="text-xs">{t('crash.exampleText')}</p>
      {example.data ? (
        <ScrollArea
          orientation="both"
          className="rounded-md border border-line bg-inset"
          viewportClassName="max-h-64"
        >
          <pre className="p-3 font-mono text-xs">{readable(example.data.envelope)}</pre>
        </ScrollArea>
      ) : (
        <QueryNotice query={example} />
      )}
    </section>
  );
}
