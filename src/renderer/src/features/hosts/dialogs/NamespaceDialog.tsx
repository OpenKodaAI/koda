import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/design-system/primitives';
import { useCommand, type HostView } from '@/services';

export interface NamespaceDialogProps {
  host: HostView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Another copy of Koda with the same data uses the host, so this one takes a place of its own there
 * (L24b §5.22). It says what stays with the other copy. A refusal is toasted for us.
 */
export function NamespaceDialog({ host, open, onOpenChange }: NamespaceDialogProps) {
  const { t } = useTranslation('hosts');
  const { run } = useCommand('hosts.update');
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('namespace.title', { name: host.name })}
      description={t('namespace.text', { name: host.name })}
      confirmLabel={t('namespace.use')}
      cancelLabel={t('common:actions.cancel')}
      tone="neutral"
      onConfirm={async () => {
        await run({ id: host.id as `hst_${string}`, patch: {}, resetNamespace: true });
      }}
    />
  );
}
