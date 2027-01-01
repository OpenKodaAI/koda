import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TaskStatus, WorkflowState } from '@/domain';
import { IconButton, toast } from '@/design-system/primitives';
import type { TaskView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useStateName } from '../../lib/use-state-name';
import { canRemoveState } from '../../lib/workflow';
import { useStates } from '../../store/use-team-workflow';
import { changeWorkflow } from '../../store/workflow-commands';
import { RowCard } from '../components/RowCard';
import { SectionHeading } from '../components/SectionHeading';
import { useLatest } from '../lib/use-latest';
import { checkStateName } from '../lib/validate';
import { StateEditor, type StateDraft } from './StateEditor';
import { StateRow } from './StateRow';
import { useStateDrag } from './use-state-drag';
import { useSteps } from './use-steps';

type WorkflowStateId = TaskView['stateId'];

/** `'new'` while a state is being added to this kind. */
export type EditingId = string | 'new' | null;

export interface KindSectionProps {
  kind: TaskStatus;
  /** Tasks per state id; absent until they are known. */
  counts?: Partial<Record<string, number>>;
  editingId: EditingId;
  onEditingChange: (id: EditingId) => void;
  onDelete: (state: WorkflowState) => void;
}

/** One stretch of the flow: the kind with its `+` on the line, and beside it the states it has. */
export function KindSection({
  kind,
  counts,
  editingId,
  onEditingChange,
  onDelete,
}: KindSectionProps) {
  const { t } = useTranslation('tasks');
  const stateName = useStateName();
  const all = useStates();
  const states = all.filter((state) => state.category === kind);
  const ids = states.map((state) => state.id);
  const fixed = kind === 'needs-you';
  const kindTitle = t(`workflow.statuses.kinds.${kind}.title`);
  const headingId = `workflow-kind-${kind}`;
  const addRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [announcement, setAnnouncement] = useState('');
  const editingNow = useLatest(editingId);

  const move = async (id: string, beforeId: string | null) => {
    const next = await changeWorkflow('workflow.reorderState', {
      id: id as WorkflowStateId,
      beforeId: beforeId as WorkflowStateId | null,
    });
    if (!next) return;
    const order = next.states.filter((state) => state.category === kind);
    const moved = order.find((state) => state.id === id);
    if (!moved) return;
    setAnnouncement(
      t('workflow.statuses.moved', {
        name: stateName(moved),
        position: order.indexOf(moved) + 1,
        total: order.length,
      }),
    );
  };
  const step = useSteps(ids, move);
  const drag = useStateDrag(listRef, ids, (id, beforeId) => void move(id, beforeId), step);

  // Focus goes back to where editing started once the editor closes.
  const close = (focusId: string) => {
    flushSync(() => onEditingChange(null));
    const target =
      focusId === 'new'
        ? addRef.current
        : listRef.current?.querySelector<HTMLElement>(
            `[data-row-id="${CSS.escape(focusId)}"] [data-row-menu]`,
          );
    target?.focus();
  };

  // Refused: the editor stays open with what was typed; the reason is in a toast.
  const save = async (
    state: WorkflowState | null,
    draft: StateDraft & { name: string },
    opened: StateDraft,
  ) => {
    const description = draft.description.trim();
    if (!state) {
      const next = await changeWorkflow('workflow.addState', {
        category: kind,
        name: draft.name,
        hue: draft.hue,
        ...(description ? { description } : {}),
      });
      if (!next) return;
      const created = next.states.find((item) => !all.some((known) => known.id === item.id));
      toast({ title: t('workflow.statuses.added', { name: draft.name }), tone: 'success' });
      if (editingNow.current === 'new') close(created?.id ?? 'new');
      return;
    }
    const next = await changeWorkflow('workflow.updateState', {
      id: state.id as WorkflowStateId,
      // Only what was changed here. Built-in states keep their translated name until then.
      ...(draft.hue === opened.hue ? {} : { hue: draft.hue }),
      ...(description === opened.description ? {} : { description }),
      ...(draft.name === opened.name ? {} : { name: draft.name }),
    });
    // Another editor can be open by now.
    if (next && editingNow.current === state.id) close(state.id);
  };

  const editor = (state: WorkflowState | null) => (
    <StateEditor
      category={kind}
      initial={{
        name: state ? stateName(state) : '',
        description: state?.description ?? '',
        hue: state ? state.hue : (states[0]?.hue ?? null),
      }}
      check={(name) => checkStateName(all, name, stateName, state?.id)}
      onSave={(draft, opened) => save(state, draft, opened)}
      onCancel={() => close(state?.id ?? 'new')}
    />
  );

  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        // One line runs through every kind, from the first to the last.
        'group/state relative grid grid-cols-1 gap-x-10 pb-2 pl-7 @xl:grid-cols-[10.5rem_minmax(0,1fr)]',
        'before:absolute before:top-0 before:bottom-0 before:left-[5px] before:w-px before:bg-line first:before:top-5 last:before:bottom-auto last:before:h-5',
      )}
    >
      <span
        aria-hidden
        className="absolute top-4 left-0 flex size-[11px] items-center justify-center rounded-full border-2 border-line-strong bg-canvas"
      />
      <div className="flex min-h-11 items-center self-start">
        <SectionHeading
          id={headingId}
          title={kindTitle}
          hint={t(`workflow.statuses.kinds.${kind}.hint`)}
          actions={
            fixed ? null : (
              <IconButton
                ref={addRef}
                size="sm"
                className="opacity-0 transition-opacity duration-(--duration-fast) group-hover/state:opacity-100 focus-visible:opacity-100 touch:opacity-100"
                label={t('workflow.statuses.add', { kind: kindTitle })}
                onClick={() => onEditingChange('new')}
                disabled={editingId === 'new'}
              >
                <Plus strokeWidth={1.75} />
              </IconButton>
            )
          }
        />
      </div>
      <div className="relative min-w-0">
        <RowCard ref={listRef} aria-labelledby={headingId} className="p-0">
          {states.map((state, index) => (
            <li key={state.id} data-row-id={state.id}>
              {editingId === state.id ? (
                editor(state)
              ) : (
                <StateRow
                  state={state}
                  name={stateName(state)}
                  count={counts?.[state.id] ?? 0}
                  fixed={fixed}
                  canRemove={canRemoveState(all, state.id)}
                  canMoveUp={index > 0}
                  canMoveDown={index < states.length - 1}
                  dragging={drag.draggingId === state.id}
                  offset={drag.offset}
                  handle={drag.handleProps(state.id)}
                  onEdit={() => onEditingChange(state.id)}
                  onMove={(direction) => step(state.id, direction)}
                  onDelete={() => onDelete(state)}
                />
              )}
            </li>
          ))}
          {editingId === 'new' ? <li>{editor(null)}</li> : null}
        </RowCard>
        {drag.indicatorTop !== null ? (
          <span
            aria-hidden
            style={{ top: drag.indicatorTop }}
            className="pointer-events-none absolute inset-x-2 z-20 h-0.5 -translate-y-1/2 rounded-full bg-fg-secondary"
          />
        ) : null}
      </div>
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </section>
  );
}
