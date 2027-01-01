import { Download, Ellipsis, FolderOpen, SquareArrowOutUpRight, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Artifact } from '@/domain';
import { IconButton, Menu, MenuItem, MenuSeparator } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { actionsFor, type ArtifactActions } from './artifact-actions';

export interface ArtifactMenuProps extends ArtifactActions {
  artifact: Artifact;
  className?: string;
}

/** The ⋯ menu on a tile or row: open, download, reveal, delete. */
export function ArtifactMenu({ artifact, className, ...given }: ArtifactMenuProps) {
  const { t } = useTranslation('agents');
  const { onOpen, onDownload, onReveal, onDelete } = actionsFor(artifact, given);
  return (
    <Menu
      align="end"
      trigger={
        <IconButton
          size="xs"
          label={t('artifacts.moreFor', { name: artifact.title })}
          className={cn('bg-surface', className)}
        >
          <Ellipsis strokeWidth={1.75} />
        </IconButton>
      }
    >
      {onOpen ? (
        <MenuItem
          icon={<SquareArrowOutUpRight strokeWidth={1.75} />}
          onSelect={() => onOpen(artifact)}
        >
          {t('common:actions.open')}
        </MenuItem>
      ) : null}
      {onDownload ? (
        <MenuItem icon={<Download strokeWidth={1.75} />} onSelect={() => onDownload(artifact)}>
          {t('common:actions.download')}
        </MenuItem>
      ) : null}
      {onReveal ? (
        <MenuItem icon={<FolderOpen strokeWidth={1.75} />} onSelect={() => onReveal(artifact)}>
          {t('artifacts.reveal')}
        </MenuItem>
      ) : null}
      {onDelete ? (
        <>
          <MenuSeparator />
          <MenuItem
            tone="danger"
            icon={<Trash2 strokeWidth={1.75} />}
            onSelect={() => onDelete([artifact])}
          >
            {t('common:actions.delete')}
          </MenuItem>
        </>
      ) : null}
    </Menu>
  );
}
