import { Plus, Tags } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TaskLabel } from '@/domain';
import { Button, EmptyState, SearchInput, toast } from '@/design-system/primitives';
import { useTaskCounts, type InputOf } from '@/services';
import { groupLabels } from '../../lib/workflow';
import { useLabels } from '../../store/use-team-workflow';
import { changeWorkflow } from '../../store/workflow-commands';
import { RowCard } from '../components/RowCard';
import { SectionHeading } from '../components/SectionHeading';
import { useLatest } from '../lib/use-latest';
import { checkLabelName } from '../lib/validate';
import { DeleteLabelDialog } from './DeleteLabelDialog';
import { LabelEditor, type LabelDraft } from './LabelEditor';
import { LabelRow } from './LabelRow';

const NEW = '__new';
type LabelId = InputOf<'workflow.updateLabel'>['id'];

function matches(label: TaskLabel, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [label.name, label.group ?? '', label.description ?? ''].some((text) =>
    text.toLowerCase().includes(q),
  );
}

/** The Labels tab: search, "New label", and the labels grouped like the label menus. */
export function LabelsTab() {
  const { t } = useTranslation('tasks');
  const labels = useLabels();
  const counts: Partial<Record<string, number>> | undefined = useTaskCounts().data?.byLabel;
  const groups = useMemo(
    () => [...new Set(labels.flatMap((label) => (label.group ? [label.group] : [])))].sort(),
    [labels],
  );
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const editingNow = useLatest(editing);
  const [deleting, setDeleting] = useState<TaskLabel | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  // The label that is being edited stays: its text would be lost with it.
  const sections = groupLabels(
    labels.filter((label) => label.id === editing || matches(label, query)),
  );

  // Focus goes back to where editing started once the editor closes.
  const close = (focusId: string) => {
    flushSync(() => setEditing(null));
    const target =
      focusId === NEW
        ? newRef.current
        : listRef.current?.querySelector<HTMLElement>(
            `[data-row-id="${CSS.escape(focusId)}"] [data-row-menu]`,
          );
    target?.focus();
  };

  // Refused: the editor stays open with what was typed; the reason is in a toast.
  const save = async (
    label: TaskLabel | null,
    draft: LabelDraft & { name: string },
    opened: LabelDraft,
  ) => {
    const group = draft.group.trim();
    const description = draft.description.trim();
    if (!label) {
      const next = await changeWorkflow('workflow.addLabel', {
        name: draft.name,
        hue: draft.hue,
        group,
        description,
      });
      if (!next) return;
      const created = next.labels.find((item) => !labels.some((known) => known.id === item.id));
      toast({ title: t('workflow.labels.added', { name: draft.name }), tone: 'success' });
      // The new label may be hidden by the search; clear it so the user sees what they made.
      if (created && !matches(created, query)) setQuery('');
      if (editingNow.current === NEW) close(created?.id ?? NEW);
      return;
    }
    const next = await changeWorkflow('workflow.updateLabel', {
      id: label.id as LabelId,
      // Only what was changed here; the rest is as it is now, maybe from another window.
      name: draft.name === opened.name ? label.name : draft.name,
      hue: draft.hue === opened.hue ? label.hue : draft.hue,
      ...(group === opened.group ? {} : { group }),
      ...(description === opened.description ? {} : { description }),
    });
    // Another editor can be open by now.
    if (next && editingNow.current === label.id) close(label.id);
  };

  const editor = (label: TaskLabel | null) => (
    <LabelEditor
      initial={{
        name: label?.name ?? '',
        group: label?.group ?? '',
        description: label?.description ?? '',
        hue: label?.hue ?? 245,
      }}
      groups={groups}
      check={(name) => checkLabelName(labels, name, label?.id)}
      onSave={(draft, opened) => save(label, draft, opened)}
      onCancel={() => close(label?.id ?? NEW)}
    />
  );

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-center gap-2">
        <SearchInput
          value={query}
          onValueChange={setQuery}
          aria-label={t('workflow.labels.search')}
          placeholder={t('workflow.labels.search')}
          clearLabel={t('workflow.labels.noResults.clear')}
          containerClassName="flex-1"
        />
        <Button
          ref={newRef}
          variant="primary"
          icon={<Plus strokeWidth={1.75} />}
          onClick={() => setEditing(NEW)}
          disabled={editing === NEW}
        >
          {t('workflow.labels.new')}
        </Button>
      </div>
      {editing === NEW ? <RowCard>{<li>{editor(null)}</li>}</RowCard> : null}
      <div ref={listRef} className="flex flex-col gap-8">
        {sections.map((section) => {
          const id = `workflow-labels-${section.group ?? 'none'}`;
          return (
            <section key={section.group ?? ''} aria-labelledby={id} className="flex flex-col gap-1">
              <SectionHeading id={id} title={section.group ?? t('workflow.labels.ungrouped')} />
              <RowCard aria-labelledby={id}>
                {section.labels.map((label) => (
                  <li key={label.id} data-row-id={label.id}>
                    {editing === label.id ? (
                      editor(label)
                    ) : (
                      <LabelRow
                        label={label}
                        count={counts?.[label.name] ?? 0}
                        onEdit={() => setEditing(label.id)}
                        onDelete={() => setDeleting(label)}
                      />
                    )}
                  </li>
                ))}
              </RowCard>
            </section>
          );
        })}
      </div>
      {sections.length === 0 && editing !== NEW ? (
        query ? (
          <EmptyState
            size="sm"
            title={t('workflow.labels.noResults.title', { query: query.trim() })}
            description={t('workflow.labels.noResults.description')}
            action={
              <Button variant="secondary" onClick={() => setQuery('')}>
                {t('workflow.labels.noResults.clear')}
              </Button>
            }
          />
        ) : (
          <EmptyState
            size="sm"
            icon={<Tags strokeWidth={1.75} className="size-6 text-fg-muted" />}
            title={t('workflow.labels.empty.title')}
            description={t('workflow.labels.empty.description')}
          />
        )
      ) : null}
      <DeleteLabelDialog
        label={deleting}
        count={deleting && counts ? (counts[deleting.name] ?? 0) : undefined}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
