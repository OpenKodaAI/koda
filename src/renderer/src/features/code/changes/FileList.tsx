import { List, ListTree } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FileChange } from '@/domain';
import { ConfirmDialog, IconButton } from '@/design-system/primitives';
import type { WorktreeChanges } from '../hooks/use-worktree-changes';
import { useChangesStore } from '../store/changes-store';
import { FileSection } from './FileSection';

import type { IndexActions } from '../hooks/use-index-actions';
import { CommandError } from '../shared/CommandError';
export type FileSelection = Pick<FileChange, 'path' | 'staged'>;
export interface FileListProps {
  actions: IndexActions;
  changes: WorktreeChanges;
  selected?: FileSelection;
  onSelect: (file: FileSelection) => void;
}

/** Staged and unstaged sections with a list/tree toggle. */
export function FileList({ actions, changes, selected, onSelect }: FileListProps) {
  const { t } = useTranslation('code');
  const view = useChangesStore((s) => s.fileView);
  const setFileView = useChangesStore((s) => s.setFileView);
  const [discarding, setDiscarding] = useState<FileChange | null>(null);

  const toggle = (change: FileChange) =>
    void actions.apply(change.staged ? 'unstage' : 'stage', [change]);
  const total = changes.staged.length + changes.unstaged.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy={actions.busy}>
      <CommandError error={actions.error} />
      <div className="flex h-9 shrink-0 items-center gap-1 pr-2 pl-3">
        <span className="text-xs font-medium text-fg-secondary">
          {t('changes.files', { count: total })}
        </span>
        <span className="flex-1" />
        <IconButton
          size="sm"
          label={t('changes.listView')}
          active={view === 'list'}
          aria-pressed={view === 'list'}
          onClick={() => setFileView('list')}
        >
          <List strokeWidth={1.75} />
        </IconButton>
        <IconButton
          size="sm"
          label={t('changes.treeView')}
          active={view === 'tree'}
          aria-pressed={view === 'tree'}
          onClick={() => setFileView('tree')}
        >
          <ListTree strokeWidth={1.75} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" inert={actions.busy}>
        <FileSection
          title={t('changes.staged')}
          changes={changes.staged}
          view={view}
          selectedPath={selected?.staged === true ? selected.path : undefined}
          bulkLabel={t('changes.unstageAll')}
          bulkAction="unstage"
          onBulk={() => void actions.apply('unstage', changes.staged)}
          onSelect={(path) => onSelect({ path, staged: true })}
          onToggleStage={toggle}
        />
        <FileSection
          title={t('changes.unstaged')}
          changes={changes.unstaged}
          view={view}
          selectedPath={selected?.staged === false ? selected.path : undefined}
          bulkLabel={t('changes.stageAll')}
          bulkAction="stage"
          onBulk={() => void actions.apply('stage', changes.unstaged)}
          onSelect={(path) => onSelect({ path, staged: false })}
          onToggleStage={toggle}
          onDiscard={setDiscarding}
        />
      </div>
      <ConfirmDialog
        open={discarding !== null}
        onOpenChange={(open) => !open && setDiscarding(null)}
        title={t('changes.discardTitle')}
        description={t('changes.discardDescription', { path: discarding?.path ?? '' })}
        confirmLabel={t('changes.discard')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={async () => {
          if (discarding) await actions.apply('discard', [discarding]);
        }}
      />
    </div>
  );
}
