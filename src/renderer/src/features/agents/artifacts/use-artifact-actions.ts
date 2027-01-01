import { useTranslation } from 'react-i18next';
import { toast } from '@/design-system/primitives';
import { readBlob, runCommand, useDataLayer, type DataLayer } from '@/services';
import type { Artifact } from '@/domain';

export async function downloadFile(layer: DataLayer, id: string, version?: number) {
  const file = await runCommand('artifacts.download', { id, version });
  if ('path' in file) return;
  const blob = await readBlob(layer, { blobId: file.blobId });
  if (blob.size !== file.sizeBytes) throw new Error('Incomplete download');
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
export function useArtifactActions() {
  const layer = useDataLayer();
  const { t } = useTranslation('agents');
  return {
    onDownload: ({ id }: Artifact) =>
      void downloadFile(layer, id).catch(() =>
        toast({ tone: 'danger', title: t('library.unavailable') }),
      ),
    onReveal:
      layer.target === 'pwa'
        ? undefined
        : ({ id }: Artifact) => void runCommand('artifacts.reveal', { id }).catch(() => undefined),
    onRename: ({ id }: Artifact, title: string) =>
      void runCommand('artifacts.rename', { id, title }).catch(() => undefined),
  };
}
