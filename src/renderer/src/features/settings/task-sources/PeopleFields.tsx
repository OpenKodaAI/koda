import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Combobox, IconButton } from '@/design-system/primitives';
import type { AgentView } from '@/services';
import type { SourceDraft, SourcePreview } from './source-draft';

type People = SourceDraft['assigneeMap'];

export interface PeopleFieldsProps {
  people: SourcePreview['users'];
  agents: readonly AgentView[];
  value: People;
  onChange: (value: People) => void;
}

/** Which agent takes the issues of a person of the tracker. */
export function PeopleFields({ people, agents, value, onChange }: PeopleFieldsProps) {
  const { t } = useTranslation('settings');
  const nameOf = (id: string) => people.find((person) => person.id === id)?.name ?? id;
  const free = people.filter((person) => !(person.id in value));
  const [first] = agents;
  const options = agents.map((agent) => ({ value: agent.id, label: agent.name }));

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium text-fg-secondary">
        {t('taskSources.fields.people')}
      </legend>
      <p className="text-xs text-fg-muted">{t('taskSources.fields.peopleHint')}</p>
      {Object.entries(value).map(([person, agent]) => (
        <div key={person} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm text-fg">{nameOf(person)}</span>
          <Combobox
            className="w-48 shrink-0"
            aria-label={t('taskSources.fields.agentOf', { name: nameOf(person) })}
            value={agent as string}
            options={options}
            placeholder={t('taskSources.fields.archived')}
            searchPlaceholder={t('taskSources.fields.searchAgents')}
            emptyText={t('taskSources.fields.none')}
            onValueChange={(next) => onChange({ ...value, [person]: next } as People)}
          />
          <IconButton
            size="sm"
            label={t('taskSources.fields.removePerson', { name: nameOf(person) })}
            onClick={() =>
              onChange(Object.fromEntries(Object.entries(value).filter(([id]) => id !== person)))
            }
          >
            <X strokeWidth={1.75} />
          </IconButton>
        </div>
      ))}
      {free.length > 0 && first ? (
        <Combobox
          aria-label={t('taskSources.fields.person')}
          placeholder={t('taskSources.fields.person')}
          searchPlaceholder={t('taskSources.fields.searchPeople')}
          emptyText={t('taskSources.fields.none')}
          options={free.map((person) => ({ value: person.id, label: person.name }))}
          onValueChange={(person) => onChange({ ...value, [person]: first.id } as People)}
        />
      ) : null}
    </fieldset>
  );
}
