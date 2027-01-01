import { Download, FolderOpen, MessageSquare, Pencil, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Artifact } from '@/domain';
import { Button, IconButton, Input, Tooltip } from '@/design-system/primitives';
import { originPath } from '../../lib/artifacts';
import { actionsFor, type ArtifactActions } from '../artifact-actions';

export interface ViewerActionsProps extends Omit<ArtifactActions, 'onOpen'> {
  artifact: Artifact;
  /** Called before leaving for the conversation or task (closes the viewer). */
  onLeave?: () => void;
}

/** Right side of the viewer toolbar. Rename swaps the buttons for a name field. */
export function ViewerActions({ artifact, onLeave, ...given }: ViewerActionsProps) {
  const { t } = useTranslation('agents');
  const { onDownload, onReveal, onRename, onDelete } = actionsFor(artifact, given);
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState<string | null>(null);
  const origin = originPath(artifact);

  if (renaming !== null && onRename) {
    const submit = (event: FormEvent) => {
      event.preventDefault();
      const title = renaming.trim();
      if (title && title !== artifact.title) onRename(artifact, title);
      setRenaming(null);
    };
    return (
      <form onSubmit={submit} className="flex items-center gap-1.5">
        <Input
          size="sm"
          autoFocus
          value={renaming}
          aria-label={t('viewer.newName')}
          onChange={(event) => setRenaming(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setRenaming(null);
            }
          }}
          className="w-64"
        />
        <Button size="sm" variant="primary" type="submit">
          {t('common:actions.save')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>
          {t('common:actions.cancel')}
        </Button>
      </form>
    );
  }

  return (
    <div className="flex items-center gap-0.5">
      {origin && artifact.origin ? (
        <Button
          size="sm"
          variant="ghost"
          icon={<MessageSquare strokeWidth={1.75} />}
          onClick={() => {
            onLeave?.();
            navigate(origin);
          }}
        >
          {artifact.origin.kind === 'conversation'
            ? t('viewer.openConversation')
            : t('viewer.openTask', { label: artifact.origin.label })}
        </Button>
      ) : null}
      {onDownload ? (
        <Tooltip content={t('common:actions.download')}>
          <IconButton
            size="sm"
            label={t('common:actions.download')}
            onClick={() => onDownload(artifact)}
          >
            <Download strokeWidth={1.75} />
          </IconButton>
        </Tooltip>
      ) : null}
      {onReveal ? (
        <Tooltip content={t('artifacts.reveal')}>
          <IconButton size="sm" label={t('artifacts.reveal')} onClick={() => onReveal(artifact)}>
            <FolderOpen strokeWidth={1.75} />
          </IconButton>
        </Tooltip>
      ) : null}
      {onRename ? (
        <Tooltip content={t('common:actions.rename')}>
          <IconButton
            size="sm"
            label={t('common:actions.rename')}
            onClick={() => setRenaming(artifact.title)}
          >
            <Pencil strokeWidth={1.75} />
          </IconButton>
        </Tooltip>
      ) : null}
      {onDelete ? (
        <Tooltip content={t('common:actions.delete')}>
          <IconButton
            size="sm"
            label={t('common:actions.delete')}
            onClick={() => onDelete([artifact])}
            className="hover:text-danger"
          >
            <Trash2 strokeWidth={1.75} />
          </IconButton>
        </Tooltip>
      ) : null}
    </div>
  );
}
