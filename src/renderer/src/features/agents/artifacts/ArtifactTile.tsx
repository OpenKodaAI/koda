import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Artifact } from '@/domain';
import { Checkbox, IconButton } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import type { ArtifactActions } from './artifact-actions';
import { ArtifactMenu } from './ArtifactMenu';
import { ArtifactThumbnail } from './ArtifactThumbnail';
import { useArtifactMeta } from './use-artifact-meta';

export interface ArtifactTileProps extends ArtifactActions {
  artifact: Artifact;
  selected: boolean;
  /** Some item is selected: checkboxes stay visible. */
  selecting: boolean;
  onSelectedChange: (selected: boolean) => void;
}

const reveal =
  'opacity-0 touch:opacity-100 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100';

/** Grid item: a large tile with a miniature of the file, then its name and one meta line. */
export function ArtifactTile({
  artifact,
  selected,
  selecting,
  onSelectedChange,
  ...actions
}: ArtifactTileProps) {
  const { t } = useTranslation('agents');
  const meta = useArtifactMeta();
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={() => actions.onOpen?.(artifact)}
        className="flex w-full flex-col gap-3 rounded-2xl text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <ArtifactThumbnail
          artifact={artifact}
          className={cn(
            'aspect-[4/3] w-full rounded-2xl',
            selected && 'outline-2 outline-offset-2 outline-accent',
          )}
        />
        <span className="flex min-w-0 flex-col gap-0.5 px-1">
          <span className="truncate text-base text-fg">{artifact.title}</span>
          <span className="truncate text-sm text-fg-muted tabular">{meta(artifact)}</span>
        </span>
      </button>
      <Checkbox
        checked={selected}
        disabled={artifact.hostId !== undefined}
        onCheckedChange={(value) => onSelectedChange(value === true)}
        aria-label={t('artifacts.select', { name: artifact.title })}
        className={cn(
          'absolute top-2.5 left-2.5 size-5 bg-surface',
          !selected && !selecting && reveal,
        )}
      />
      <div className="absolute top-2 right-2 flex items-center gap-1">
        {actions.onDownload ? (
          <IconButton
            size="xs"
            label={t('artifacts.downloadFor', { name: artifact.title })}
            onClick={() => actions.onDownload?.(artifact)}
            className={cn('bg-surface shadow-sm', reveal)}
          >
            <Download strokeWidth={1.75} />
          </IconButton>
        ) : null}
        <ArtifactMenu artifact={artifact} {...actions} className={cn('shadow-sm', reveal)} />
      </div>
    </li>
  );
}
