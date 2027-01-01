import { useState } from 'react';
import type { TaskStatus, WorkflowState } from '@/domain';
import { useTaskCounts } from '@/services';
import { DeleteStateDialog } from './DeleteStateDialog';
import { KindSection, type EditingId } from './KindSection';

/** Needs you first (set by agents), then every kind the team can shape, in board order. */
const kinds: TaskStatus[] = [
  'needs-you',
  'backlog',
  'planned',
  'in-progress',
  'in-review',
  'done',
  'cancelled',
];

/** The Statuses tab: the way of a task from top to bottom, with the states of each kind on it. */
export function StatusesTab() {
  const counts: Partial<Record<string, number>> | undefined = useTaskCounts().data?.byState;
  const [editing, setEditing] = useState<{ kind: TaskStatus; id: EditingId } | null>(null);
  const [deleting, setDeleting] = useState<WorkflowState | null>(null);

  return (
    <div className="@container">
      <div className="flex flex-col">
        {kinds.map((kind) => (
          <KindSection
            key={kind}
            kind={kind}
            counts={counts}
            editingId={editing?.kind === kind ? editing.id : null}
            onEditingChange={(id) => setEditing(id ? { kind, id } : null)}
            onDelete={setDeleting}
          />
        ))}
      </div>
      <DeleteStateDialog
        state={deleting}
        count={deleting && counts ? (counts[deleting.id] ?? 0) : undefined}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
