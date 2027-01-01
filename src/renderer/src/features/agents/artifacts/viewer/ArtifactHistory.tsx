import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Button, Dialog, IconButton } from '@/design-system/primitives';
import { ExternalLink, History } from 'lucide-react';
import { runCommand, useDataLayer, type OutputOf } from '@/services';
import { downloadFile } from '../use-artifact-actions';
export function ArtifactHistory({ artifact }: { artifact: OutputOf<'artifacts.get'> }) {
  const { t } = useTranslation('agents');
  const dates = useDates();
  const layer = useDataLayer();
  const [open, set] = useState(false);
  const { id, versions, currentVersion } = artifact;
  const here = artifact.hostId === undefined;
  return (
    <>
      {layer.target !== 'pwa' && here && artifact.state === 'present' && (
        <IconButton
          size="sm"
          label={t('files.open')}
          onClick={() => void runCommand('artifacts.open', { id }).catch(() => undefined)}
        >
          <ExternalLink strokeWidth={1.75} />
        </IconButton>
      )}
      <IconButton size="sm" label={t('transfer.history')} onClick={() => set(true)}>
        <History strokeWidth={1.75} />
      </IconButton>
      <Dialog
        open={open}
        onOpenChange={set}
        title={t('transfer.history')}
        closeLabel={t('common:actions.close')}
      >
        {versions.map((row) => (
          <div
            key={row.version}
            className="flex flex-wrap items-center justify-between gap-2 py-1 text-sm"
          >
            <span>
              v{row.version} · {row.author} · {dates.dateTime(row.createdAt)}
            </span>
            <Button
              size="sm"
              disabled={here && !row.blobId}
              onClick={() => void downloadFile(layer, id, row.version).catch(() => undefined)}
            >
              {t('common:actions.download')}
            </Button>
            {here && (row.version !== currentVersion || artifact.state === 'missing') && (
              <Button
                size="sm"
                disabled={!row.blobId}
                onClick={() =>
                  void runCommand('artifacts.restoreVersion', { id, version: row.version })
                    .then(() => set(false))
                    .catch(() => undefined)
                }
              >
                {t('transfer.restore')}
              </Button>
            )}
          </div>
        ))}
      </Dialog>
    </>
  );
}
