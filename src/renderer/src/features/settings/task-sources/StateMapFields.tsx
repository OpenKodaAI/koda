import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Select } from '@/design-system/primitives';
import { useStateName } from '@/features/tasks';
import { useQuery } from '@/services';
import type { SourceDraft, SourceLink, SourcePreview } from './source-draft';
import { SERVICE } from './use-trackers';

type StateMap = SourceDraft['stateMap'];

export interface StateMapFieldsProps {
  source: SourceLink['source'];
  preview: SourcePreview;
  value: StateMap;
  onChange: (value: StateMap) => void;
}

/** No state of a tracker has this id: ids are never empty there and never have a space. */
const NOT_SENT = ' ';

/** Which status stands for which, in both directions (L17 §5.10.3). */
export function StateMapFields({ source, preview, value, onChange }: StateMapFieldsProps) {
  const { t } = useTranslation('settings');
  const nameOf = useStateName();
  const id = useId();
  const { data: workflow } = useQuery('workflow.get', {});
  const board = (workflow?.states ?? []).map((state) => ({
    value: state.id,
    label: nameOf(state),
  }));
  const upstream = preview.upstreamStates.map((state) => ({ value: state.id, label: state.name }));
  const service = SERVICE[source];

  return (
    <>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium text-fg-secondary">
          {t('taskSources.fields.in', { service })}
        </legend>
        {preview.upstreamStates.map((state) => (
          <div key={state.id} className="flex items-center gap-3">
            <label
              htmlFor={`${id}-in-${state.id}`}
              className="flex min-w-0 flex-1 items-center gap-2 text-sm text-fg"
            >
              <span className="truncate">{state.name}</span>
              {value.in[state.id] === undefined ? (
                <Badge size="sm">{t('taskSources.fields.new')}</Badge>
              ) : null}
            </label>
            <Select
              id={`${id}-in-${state.id}`}
              className="w-48 shrink-0"
              value={value.in[state.id] ?? ''}
              placeholder={t('taskSources.fields.byType')}
              options={board}
              onValueChange={(next) =>
                onChange({ ...value, in: { ...value.in, [state.id]: next } } as StateMap)
              }
            />
          </div>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium text-fg-secondary">
          {t('taskSources.fields.out', { service })}
        </legend>
        {board.map((state) => (
          <div key={state.value} className="flex items-center gap-3">
            <label
              htmlFor={`${id}-out-${state.value}`}
              className="min-w-0 flex-1 truncate text-sm text-fg"
            >
              {state.label}
            </label>
            <Select
              id={`${id}-out-${state.value}`}
              className="w-48 shrink-0"
              value={value.out[state.value] ?? NOT_SENT}
              options={[{ value: NOT_SENT, label: t('taskSources.fields.notSent') }, ...upstream]}
              onValueChange={(next) =>
                onChange({
                  ...value,
                  out: { ...value.out, [state.value]: next === NOT_SENT ? null : next },
                })
              }
            />
          </div>
        ))}
      </fieldset>
    </>
  );
}
