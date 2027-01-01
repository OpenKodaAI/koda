import { Command } from 'cmdk';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { categories, orderedStates, statesIn } from '../lib/workflow';
import { useStateName } from '../lib/use-state-name';
import { useStates } from '../store/use-team-workflow';
import { PickerItem } from './PickerItem';
import { PickerPopover } from './PickerPopover';
import { StateGlyph } from './StateGlyph';

export interface StatePickerProps {
  /** Current state id. */
  value: string;
  onChange: (stateId: string) => void;
  /** The button that opens the menu. */
  trigger: ReactElement;
  align?: 'start' | 'center' | 'end';
}

/**
 * Searchable status menu: the team's states grouped by kind, every group set off by the same
 * hairline and none headed (most kinds hold one state, whose name would just repeat the heading;
 * the glyph already shows the kind, and searching by kind name still works). Each state has its
 * glyph and a check on the current one. Number keys 1–9 pick a state while the search is empty.
 */
export function StatePicker({ value, onChange, trigger, align }: StatePickerProps) {
  const { t } = useTranslation('tasks');
  const nameOf = useStateName();
  const states = orderedStates(useStates());
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
  };

  return (
    <PickerPopover
      trigger={trigger}
      open={open}
      onOpenChange={setOpen}
      label={t('fields.status')}
      searchPlaceholder={t('picker.searchStates')}
      query={query}
      onQueryChange={(next) => {
        // A digit on an empty search is a shortcut, not a query.
        const index = /^[1-9]$/.test(next) && !query ? Number(next) - 1 : -1;
        if (index >= 0 && states[index]) pick(states[index].id);
        else setQuery(next);
      }}
      emptyText={t('picker.noStates')}
      align={align}
    >
      {categories.map((category) => {
        const group = statesIn(states, category);
        if (group.length === 0) return null;
        const first = states[0]?.category === category;
        return (
          <Command.Group
            key={category}
            // A hairline between kinds; while searching the list is short enough without it.
            className={first || query ? undefined : '-mx-1 mt-1 border-t border-line px-1 pt-1'}
          >
            {group.map((state) => (
              <PickerItem
                key={state.id}
                value={`${state.id} ${nameOf(state)}`}
                keywords={[nameOf(state), t(`kind.${category}`)]}
                icon={<StateGlyph state={state} />}
                checked={state.id === value}
                hint={query ? undefined : states.indexOf(state) + 1}
                onSelect={() => pick(state.id)}
              >
                {nameOf(state)}
              </PickerItem>
            ))}
          </Command.Group>
        );
      })}
    </PickerPopover>
  );
}
