import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Combobox, Field, Input, RadioGroup } from '@/design-system/primitives';
import { useAgentViews } from '@/services/agents';
import { KeyHint } from './KeyHint';
import { PeopleFields } from './PeopleFields';
import type { SourceDraft, SourceLink, SourcePreview } from './source-draft';
import { StateMapFields } from './StateMapFields';

export interface SourceFieldsProps {
  source: SourceLink['source'];
  accountId: string;
  /** Undefined while the tracker cannot be read; `notice` says so in its place. */
  preview: SourcePreview | undefined;
  notice?: ReactNode;
  draft: SourceDraft;
  onChange: (draft: SourceDraft) => void;
}

const NOBODY = 'nobody';

/** What comes in from a source and where it lands. */
export function SourceFields({
  source,
  accountId,
  preview,
  notice,
  draft,
  onChange,
}: SourceFieldsProps) {
  const { t } = useTranslation('settings');
  const { data: agents = [] } = useAgentViews();
  const set = (patch: Partial<SourceDraft>) => onChange({ ...draft, ...patch });
  const needsKey = preview?.needs === 'api-credential';

  return (
    <div className="flex flex-col gap-5">
      {needsKey ? <KeyHint source={source} accountId={accountId} /> : null}
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-fg-secondary">
          {t('taskSources.fields.importMode')}
        </span>
        <RadioGroup
          aria-label={t('taskSources.fields.importMode')}
          value={draft.importMode}
          onValueChange={(importMode) => set({ importMode })}
          options={(['manual', 'auto'] as const).map((value) => ({
            value,
            label: t(`taskSources.import.${value}`),
            disabled: value === 'auto' && needsKey,
          }))}
        />
      </div>
      <Field
        label={t('taskSources.fields.filter')}
        hint={t(`taskSources.fields.filterHint${source === 'jira' ? 'Jira' : 'Linear'}`)}
      >
        <Input
          className="font-mono"
          value={draft.filter}
          maxLength={500}
          spellCheck={false}
          onChange={(event) => set({ filter: event.target.value })}
        />
      </Field>
      <Field
        label={t('taskSources.fields.defaultAgent')}
        hint={t('taskSources.fields.defaultAgentHint')}
      >
        <Combobox
          value={draft.defaultAssigneeAgentId ?? NOBODY}
          placeholder={t('taskSources.fields.archived')}
          searchPlaceholder={t('taskSources.fields.searchAgents')}
          emptyText={t('taskSources.fields.none')}
          options={[
            { value: NOBODY as string, label: t('taskSources.fields.nobody') },
            ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
          ]}
          onValueChange={(id) =>
            set({
              defaultAssigneeAgentId: (id === NOBODY
                ? null
                : id) as SourceDraft['defaultAssigneeAgentId'],
            })
          }
        />
      </Field>
      {preview ? (
        <>
          <PeopleFields
            people={preview.users}
            agents={agents}
            value={draft.assigneeMap}
            onChange={(assigneeMap) => set({ assigneeMap })}
          />
          <StateMapFields
            source={source}
            preview={preview}
            value={draft.stateMap}
            onChange={(stateMap) => set({ stateMap })}
          />
        </>
      ) : (
        notice
      )}
    </div>
  );
}
