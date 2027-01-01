import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Artifact } from '@/domain';
import { ConfirmDialog, toast } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { runCommand } from '@/services';
import { totalSize } from '../lib/artifacts';
export function useDeleteArtifacts(onDeleted?: (ids: string[]) => void): {
  request: (items: Artifact[]) => void;
  dialog: ReactNode;
} {
  const { t } = useTranslation('agents');
  const [pending, setPending] = useState<Artifact[] | null>(null);

  const items = pending ?? [];
  const bytes = formatBytes(totalSize(items));
  const single = items.length === 1 ? items[0] : undefined;

  const confirm = () => {
    const ids = items.map((item) => item.id);
    void runCommand('artifacts.delete', { ids })
      .then(({ freedBytes }) => {
        onDeleted?.(ids);
        toast({
          tone: 'success',
          title: single
            ? t('artifacts.deleted', { name: single.title })
            : t('artifacts.deletedMany', { count: items.length }),
          description: t('artifacts.freed', { size: formatBytes(freedBytes) }),
          action: {
            label: t('common:actions.undo'),
            onClick: () => {
              void runCommand('artifacts.restore', { ids }).catch(() => undefined);
            },
          },
        });
      })
      .catch(() => undefined);
    setPending(null);
  };

  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => !open && setPending(null)}
      title={
        single
          ? t('artifacts.deleteOne', { name: single.title })
          : t('artifacts.deleteMany', { count: items.length })
      }
      description={t('artifacts.deleteHint', { size: bytes })}
      confirmLabel={t('common:actions.delete')}
      cancelLabel={t('common:actions.cancel')}
      closeLabel={t('common:actions.close')}
      onConfirm={confirm}
    />
  );

  return { request: (next) => next.length > 0 && setPending(next), dialog };
}
