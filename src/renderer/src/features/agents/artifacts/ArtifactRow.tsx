import { useTranslation } from 'react-i18next';
import type { Artifact } from '@/domain';
import { Checkbox } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import type { ArtifactActions } from './artifact-actions';
import { ArtifactMenu } from './ArtifactMenu';
import { ArtifactThumbnail } from './ArtifactThumbnail';
import { useArtifactMeta } from './use-artifact-meta';

export interface ArtifactRowProps extends ArtifactActions {
  artifact: Artifact;
  selected: boolean;
  onSelectedChange: (selected: boolean) => void;
}

/** List item: checkbox, small miniature, name over summary, "format · size · age" on the right. */
export function ArtifactRow({
  artifact,
  selected,
  onSelectedChange,
  ...actions
}: ArtifactRowProps) {
  const { t } = useTranslation('agents');
  const meta = useArtifactMeta();
  return (
    <li
      className={cn(
        'group relative flex min-h-14 items-center gap-3 rounded-xl px-3 py-2 transition-colors duration-(--duration-fast)',
        selected ? 'bg-selected' : 'hover:bg-hover',
      )}
    >
      <Checkbox
        checked={selected}
        disabled={artifact.hostId !== undefined}
        onCheckedChange={(value) => onSelectedChange(value === true)}
        aria-label={t('artifacts.select', { name: artifact.title })}
      />
      <button
        type="button"
        onClick={() => actions.onOpen?.(artifact)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left"
      >
        <ArtifactThumbnail
          artifact={artifact}
          size="row"
          className="h-10 w-13 shrink-0 rounded-lg"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-base text-fg">{artifact.title}</span>
          <span className="truncate text-sm text-fg-muted">{artifact.summary}</span>
        </span>
        <span className="hidden shrink-0 text-sm text-fg-muted tabular sm:block">
          {meta(artifact)}
        </span>
      </button>
      <ArtifactMenu
        artifact={artifact}
        {...actions}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 touch:opacity-100"
      />
    </li>
  );
}
