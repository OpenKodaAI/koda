import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '@/design-system/primitives';
import { runCommand } from '@/services';
import { family, type Installation } from './installations';
import { useRuntimeAction } from './use-runtime-action';

interface DisclosureProps {
  entry: Installation;
  name: string;
  onClose: () => void;
  onChanged: () => void;
}
export function RuntimeDisclosure({ entry, name, onClose, onChanged }: DisclosureProps) {
  const { t } = useTranslation('providers');
  const { pending, failure, run } = useRuntimeAction();
  const group = family(entry.kind);
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!pending) onClose();
      }}
      title={t('runtime.enable', { name })}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={pending}
            disabled={!entry.disclosureVersion || !entry.supported}
            onClick={() =>
              void run(
                () =>
                  runCommand('runtimes.setFlag', {
                    kind: entry.kind,
                    enabled: true,
                    disclosureVersion: entry.disclosureVersion,
                  }),
                () => {
                  onClose();
                  onChanged();
                },
              )
            }
          >
            {t('runtime.accept')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>{t('runtime.terms', { name })}</p>
        <p>{t('runtime.risks.' + group)}</p>
        <p>{t('runtime.limits')}</p>
        <p>{t('runtime.disableHint')}</p>
        <p className="text-xs text-fg-muted">
          {t('runtime.disclosureVersion', { version: entry.disclosureVersion })}
        </p>
        {failure && (
          <p role="alert" className="text-danger">
            {failure}
          </p>
        )}
      </div>
    </Dialog>
  );
}
