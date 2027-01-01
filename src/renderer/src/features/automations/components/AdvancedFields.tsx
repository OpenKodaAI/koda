import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { ControlRow, Field, Fold, Input, ModelSelect, Select } from '@/design-system/primitives';
import {
  coreEntityId,
  coreModelId,
  legacyModelId,
  useQuery,
  type AgentView,
  type CoreAutomation,
} from '@/services';
import type { AutomationDraft } from '../lib/draft';
import { useModelSelectLabels } from '@/shared/models';
import { HostSelect } from '@/features/hosts';
import { HostCliNote } from '@/features/providers';
import { HostPanel } from './host/HostPanel';
import { MissedFields } from './MissedFields';
import { PrecheckFields } from './PrecheckFields';

export interface AdvancedFieldsProps {
  value: AutomationDraft;
  automation: Pick<CoreAutomation, 'id' | 'name' | 'hostInstall'> | undefined;
  providers: Provider[];
  /** The agent that runs it; its model is what "Agent's model" means. */
  agent: AgentView | undefined;
  onChange: (patch: Partial<AutomationDraft>) => void;
}

const TIMES = [2, 5, 10, 15, 30, 60, 120, 240];

/** What few people need, one line until it is opened: model, limits, overlap, missed times, host, check. */
export function AdvancedFields({
  value,
  automation,
  providers,
  agent,
  onChange,
}: AdvancedFieldsProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const labels = useModelSelectLabels();
  const { data: guardrails } = useQuery('guardrails.state', {});
  const longest = guardrails?.limits.unattendedWallMinutes;
  const times = [
    ...new Set([
      ...TIMES.filter((count) => longest === undefined || count <= longest),
      ...(longest === undefined ? [] : [longest]),
      value.maxMinutes,
    ]),
  ].sort((a, b) => a - b);
  const section = value.triggerKind;
  const overlap = value[section].overlap;
  const rates = [...new Set([1, 5, 10, 20, 60, value.maxRunsPerHour])].sort((a, b) => a - b);
  const agentModel = agent
    ? providers.flatMap((provider) => provider.models).find((model) => model.id === agent.modelId)
    : undefined;
  return (
    <Fold title={t('form.advanced')} level={3} className="gap-1 pl-0">
      <ControlRow
        title={t('form.model')}
        control={
          <ModelSelect
            variant="plain"
            runtimeInTrigger={false}
            aria-label={t('form.model')}
            providers={providers}
            value={value.modelId ? legacyModelId(value.modelId) : null}
            onValueChange={(modelId) => onChange({ modelId: modelId ? coreModelId(modelId) : '' })}
            labels={labels}
            inherit={{
              label: t('form.modelDefault'),
              description: agentModel
                ? t('form.modelInheritNamed', { agent: agent?.name, model: agentModel.name })
                : t('form.modelInheritHint'),
            }}
          />
        }
      />
      <ControlRow
        title={t('form.maxRun')}
        control={
          <Select
            variant="plain"
            aria-label={t('form.maxRun')}
            value={String(value.maxMinutes)}
            onValueChange={(minutes) => onChange({ maxMinutes: Number(minutes) })}
            options={times.map((count) => ({
              value: String(count),
              label: t('form.minutes', { count }),
            }))}
          />
        }
      />
      <ControlRow
        title={t('form.maxRunsPerHour')}
        control={
          <Select
            variant="plain"
            aria-label={t('form.maxRunsPerHour')}
            value={String(value.maxRunsPerHour)}
            onValueChange={(count) => onChange({ maxRunsPerHour: Number(count) })}
            options={rates.map((count) => ({ value: String(count), label: String(count) }))}
          />
        }
      />
      <ControlRow
        title={t('form.overlap')}
        control={
          <Select
            variant="plain"
            aria-label={t('form.overlap')}
            value={overlap}
            onValueChange={(next) => onChange({ [section]: { ...value[section], overlap: next } })}
            options={(['skip', 'queue'] as const).map((policy) => ({
              value: policy,
              label: t(`overlap.${policy}`),
            }))}
          />
        }
      />
      {section === 'schedule' ? (
        <MissedFields
          value={value.schedule}
          onChange={(patch) => onChange({ schedule: { ...value.schedule, ...patch } })}
        />
      ) : null}
      <HostSelect row value={value.hostId} onValueChange={(hostId) => onChange({ hostId })} />
      {agent ? (
        <HostCliNote
          agentId={coreEntityId('agt', agent.id) as `agt_${string}`}
          hostId={value.hostId}
        />
      ) : null}
      <HostPanel automation={automation} hostId={value.hostId} />
      <div className="flex flex-col gap-4 pt-4">
        <PrecheckFields value={value} onChange={onChange} />
        <Field
          label={t('form.description')}
          optional
          optionalLabel={t('common:optional')}
          htmlFor={`${id}-description`}
        >
          <Input
            id={`${id}-description`}
            value={value.description}
            onChange={(event) => onChange({ description: event.target.value })}
            placeholder={t('form.descriptionPlaceholder')}
          />
        </Field>
      </div>
    </Fold>
  );
}
