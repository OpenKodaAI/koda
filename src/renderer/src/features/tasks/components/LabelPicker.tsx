import { Command } from 'cmdk';
import { Plus } from 'lucide-react';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { groupLabels, normalizeLabel, palette } from '../lib/workflow';
import { useLabels } from '../store/use-team-workflow';
import { changeWorkflow } from '../store/workflow-commands';
import { PickerItem } from './PickerItem';
import { PickerPopover } from './PickerPopover';
import { hueColor } from './StateGlyph';

export interface LabelPickerProps {
  /** Label names on the task. */
  value: string[];
  onChange: (labels: string[]) => void;
  trigger: ReactElement;
  align?: 'start' | 'center' | 'end';
}

const hues = palette.filter((hue): hue is number => hue !== null);

/**
 * Multi-select label menu: the workflow's labels grouped under quiet headings ("type / bug"),
 * coloured dots, checks on the chosen ones, and "Create label «x»" when nothing matches.
 */
export function LabelPicker({ value, onChange, trigger, align }: LabelPickerProps) {
  const { t } = useTranslation('tasks');
  const labels = useLabels();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const groups = groupLabels(labels);
  // Labels on the task that the catalogue doesn't know (imported tasks) still show, ungrouped.
  const unknown = value.filter((name) => !labels.some((label) => label.name === name));

  const toggle = (name: string) =>
    onChange(value.includes(name) ? value.filter((item) => item !== name) : [...value, name]);

  const draft = normalizeLabel(query);
  const q = query.trim().toLowerCase();
  const matches =
    q.length > 0 &&
    (labels.some(
      (label) => label.name.includes(q) || `${label.group ?? ''} / ${label.name}`.includes(q),
    ) ||
      unknown.some((name) => name.includes(q)));
  const canCreate = draft.length > 0 && !matches;

  const create = async () => {
    const hue = hues[labels.length % hues.length]!;
    const workflow = await changeWorkflow('workflow.addLabel', { name: draft, hue });
    // Refused: what was typed stays, the reason is in a toast.
    if (!workflow) return;
    onChange([...value, draft]);
    setQuery('');
  };

  return (
    <PickerPopover
      trigger={trigger}
      open={open}
      onOpenChange={setOpen}
      label={t('fields.labels')}
      searchPlaceholder={t('picker.searchLabels')}
      query={query}
      onQueryChange={setQuery}
      emptyText={canCreate ? undefined : t('picker.noLabels')}
      align={align}
    >
      {unknown.length > 0 ? (
        <Command.Group>
          {unknown.map((name) => (
            <PickerItem
              key={name}
              value={name}
              icon={<Dot hue={null} />}
              checked
              onSelect={() => toggle(name)}
            >
              {name}
            </PickerItem>
          ))}
        </Command.Group>
      ) : null}
      {groups.map(({ group, labels: items }) => (
        <Command.Group key={group ?? ''} heading={group ?? undefined}>
          {items.map((label) => (
            <PickerItem
              key={label.id}
              value={group ? `${group} / ${label.name}` : label.name}
              keywords={[label.name, label.description ?? '']}
              icon={<Dot hue={label.hue} />}
              checked={value.includes(label.name)}
              onSelect={() => toggle(label.name)}
            >
              {group ? (
                <>
                  <span className="text-fg-muted">{group} / </span>
                  {label.name}
                </>
              ) : (
                label.name
              )}
            </PickerItem>
          ))}
        </Command.Group>
      ))}
      {canCreate ? (
        <Command.Item
          value={`create ${draft}`}
          forceMount
          onSelect={() => void create()}
          className="flex h-control-md cursor-default items-center gap-2 rounded-sm px-2 text-sm text-fg-secondary select-none data-[selected=true]:bg-hover data-[selected=true]:text-fg"
        >
          <Plus strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
          <span className="truncate">{t('picker.createLabel', { name: draft })}</span>
        </Command.Item>
      ) : null}
    </PickerPopover>
  );
}

function Dot({ hue }: { hue: number | null }) {
  return (
    <span
      aria-hidden
      className="size-2 rounded-full bg-fg-muted"
      style={hue === null ? undefined : { background: hueColor(hue) }}
    />
  );
}
