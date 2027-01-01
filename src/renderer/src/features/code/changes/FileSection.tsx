import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import type { FileChange } from '@/domain';
import { IconButton, SectionHeader } from '@/design-system/primitives';
import { Collapse } from '@/design-system/motion';
import type { FileView } from '../store/changes-store';
import { FileRow } from './FileRow';
import { FileTreeRows } from './FileTreeRows';

export interface FileSectionProps {
  title: string;
  changes: FileChange[];
  view: FileView;
  selectedPath?: string;
  /** Label of the "Stage all" / "Unstage all" action. */
  bulkLabel: string;
  bulkAction: 'stage' | 'unstage';
  onBulk: () => void;
  onSelect: (path: string) => void;
  onToggleStage: (change: FileChange) => void;
  /** Working tree changes only: Discard cannot act on the index. */
  onDiscard?: (change: FileChange) => void;
}

/** "Staged changes (2)" / "Changes (3)": collapsible, with a bulk action on hover. */
export function FileSection({
  title,
  changes,
  view,
  selectedPath,
  bulkLabel,
  bulkAction,
  onBulk,
  onSelect,
  onToggleStage,
  onDiscard,
}: FileSectionProps) {
  const [collapsed, setCollapsed] = useState(false);
  if (changes.length === 0) return null;
  return (
    <section className="flex flex-col">
      <SectionHeader
        title={title}
        count={changes.length}
        collapsed={collapsed}
        onToggle={() => setCollapsed((value) => !value)}
        actions={
          <IconButton size="sm" label={bulkLabel} onClick={onBulk}>
            {bulkAction === 'stage' ? <Plus strokeWidth={1.75} /> : <Minus strokeWidth={1.75} />}
          </IconButton>
        }
      />
      <Collapse open={!collapsed}>
        <div className="flex flex-col pb-1">
          {view === 'tree' ? (
            <FileTreeRows
              changes={changes}
              selectedPath={selectedPath}
              onSelect={onSelect}
              onToggleStage={onToggleStage}
              onDiscard={onDiscard}
            />
          ) : (
            changes.map((change) => (
              <FileRow
                key={change.path}
                change={change}
                selected={change.path === selectedPath}
                onSelect={() => onSelect(change.path)}
                onToggleStage={() => onToggleStage(change)}
                onDiscard={onDiscard ? () => onDiscard(change) : undefined}
              />
            ))
          )}
        </div>
      </Collapse>
    </section>
  );
}
