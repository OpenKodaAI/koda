import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

export interface TrustFolderDialogProps {
  /** The folder as it is on disk, which is not always what was typed. */
  path: string;
  /** Its project config files, as the Core lists them. Empty when it has none. */
  files: string;
  onTrusted: () => void;
  onClose: () => void;
}

/** Asks before an agent may work in a folder outside the workspace folder (L03 §5.13, L10 §5.5). */
export function TrustFolderDialog({ path, files, onTrusted, onClose }: TrustFolderDialogProps) {
  const { t } = useTranslation('agents');
  const trust = useCommand('folders.trust');
  const pending = trust.state === 'pending';
  const submit = async () => {
    if (await trust.run({ path })) onTrusted();
  };
  return (
    <Dialog
      open
      busy={pending}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('storage.trust.title')}
      description={t('storage.trust.about')}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="primary" loading={pending} onClick={() => void submit()}>
            {t('storage.trust.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-fg-secondary">
        <p className="rounded-md border border-line bg-inset px-2.5 py-2 font-mono text-xs break-all text-fg">
          {path}
        </p>
        {files ? (
          <p>
            {t('storage.trust.files')}{' '}
            <span className="font-mono text-xs break-all text-fg">{files}</span>
          </p>
        ) : null}
        {trust.error ? (
          <p role="alert" className="text-xs text-danger">
            {translateMessage(trust.error.messageRef)}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
