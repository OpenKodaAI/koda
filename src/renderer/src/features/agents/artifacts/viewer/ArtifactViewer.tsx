import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useQuery } from '@/services';
import { Retry } from '../../common/Retry';
import { ArtifactHistory } from './ArtifactHistory';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { Artifact, MascotSpec } from '@/domain';
import { Dialog, IconButton } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { neighbour } from '../../lib/artifacts';
import type { ArtifactActions } from '../artifact-actions';
import { useFormatLabel } from '../use-format-label';
import { ArtifactPreviewBody } from './ArtifactPreviewBody';
import { ViewerActions } from './ViewerActions';

export interface ArtifactViewerProps extends Omit<ArtifactActions, 'onOpen'> {
  /** The list to browse with prev/next (the same order the user sees). */
  artifacts: Artifact[];
  /** Open artifact id, or `null` when closed. */
  openId: string | null;
  onOpenIdChange: (id: string | null) => void;
  /** Mascot of the producing agent, for loading and error states. */
  mascot?: MascotSpec;
  /** Name of the producing agent, shown in the meta line. */
  agentName?: string;
}

const ownsKeys = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.closest('input, textarea, select, [contenteditable="true"], [data-own-keys]') !== null ||
    target.closest('[role="menu"], [role="listbox"]') !== null);

/**
 * Full preview of an artifact in a large dialog: toolbar (prev/next, open in conversation,
 * download, reveal in folder, rename, delete), then the viewer for its type.
 * ← / → browse the list; Esc closes.
 */
export function ArtifactViewer({
  artifacts,
  openId,
  onOpenIdChange,
  mascot,
  agentName,
  ...actions
}: ArtifactViewerProps) {
  const { t } = useTranslation('agents');
  const dates = useDates();
  const format = useFormatLabel();
  const current = useQuery('artifacts.get', { id: openId ?? '' }, { enabled: !!openId });
  const artifact = current.data;
  const index = artifacts.findIndex((item) => item.id === openId);
  const step = (direction: 1 | -1) => {
    if (!artifact) return;
    const next = neighbour(artifacts, artifact.id, direction);
    if (next) onOpenIdChange(next.id);
  };

  useEffect(() => {
    if (!artifact) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (ownsKeys(event.target)) return;
      event.preventDefault();
      const next = neighbour(artifacts, artifact.id, event.key === 'ArrowRight' ? 1 : -1);
      if (next) onOpenIdChange(next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [artifact, artifacts, onOpenIdChange]);

  const meta = artifact
    ? [
        format(artifact),
        formatBytes(artifact.sizeBytes),
        t('viewer.updated', {
          date: dates.timeOrDay(artifact.updatedAt, new Date()),
        }),
        agentName ? t('viewer.by', { name: agentName }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  return (
    <Dialog
      open={openId !== null}
      onOpenChange={(open) => !open && onOpenIdChange(null)}
      title={artifact?.title ?? t('files.page')}
      description={meta}
      closeLabel={t('common:actions.close')}
      size="xl"
      initialFocus="first"
      className="h-[88vh] max-h-[88vh] max-w-6xl"
      bodyClassName="flex flex-col p-0 overflow-hidden"
    >
      {artifact ? (
        <>
          <div className="flex h-11 shrink-0 items-center gap-2 border-t border-b border-line px-3">
            <div className="flex items-center gap-0.5">
              <IconButton
                size="sm"
                label={t('viewer.previous')}
                disabled={artifacts.length < 2}
                onClick={() => step(-1)}
              >
                <ChevronLeft strokeWidth={1.75} />
              </IconButton>
              <IconButton
                size="sm"
                label={t('viewer.next')}
                disabled={artifacts.length < 2}
                onClick={() => step(1)}
              >
                <ChevronRight strokeWidth={1.75} />
              </IconButton>
              <span className="px-1.5 text-xs text-fg-muted tabular">
                {index >= 0 && t('viewer.position', { n: index + 1, total: artifacts.length })}
              </span>
            </div>
            <span className="flex-1" />
            <ArtifactHistory key={artifact.id} artifact={artifact} />
            <ViewerActions artifact={artifact} {...actions} onLeave={() => onOpenIdChange(null)} />
          </div>
          <div className="flex min-h-0 flex-1 flex-col rounded-b-xl">
            {artifact.state !== 'present' ? (
              <p role="alert" className="p-5">
                {t('files.missing')}
              </p>
            ) : (
              <ArtifactPreviewBody
                key={artifact.id}
                artifact={artifact}
                mascot={mascot}
                onDownload={actions.onDownload}
              />
            )}
          </div>
        </>
      ) : current.status === 'loading' ? (
        <p className="p-5">{t('viewer.loading', { name: '' })}</p>
      ) : (
        <div className="p-5">
          <p>{t('files.missing')}</p>
          <Retry retry={current.refetch} />
        </div>
      )}
    </Dialog>
  );
}
