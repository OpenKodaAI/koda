import { ChevronRight } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Collapsible, Field, ModelSelect, Select } from '@/design-system/primitives';
import {
  coreEntityId,
  coreModelId,
  legacyModelId,
  useQuery,
  type AgentView,
  type CoreAutomation,
} from '@/services';
import { cn } from '@/shared/lib/cn';
import type { AutomationDraft } from '../lib/draft';
import { useModelSelectLabels } from '@/shared/models';
import { HostSelect } from '@/features/hosts';
import { HostCliNote } from '@/features/providers';
import { HostPanel } from './host/HostPanel';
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

/** Collapsed by default: model, limits, overlap, the check before a run and the host. */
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
    <Collapsible
      trigger={(open) => (
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-sm text-sm font-medium text-fg-secondary outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronRight
            strokeWidth={1.75}
            className={cn(
              'size-4 transition-transform duration-(--duration-base)',
              open && 'rotate-90',
            )}
          />
          {t('form.advanced')}
        </button>
      )}
    >
      <div className="flex flex-col gap-3 pt-3 pl-5.5">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('form.model')} htmlFor={`${id}-model`}>
            <ModelSelect
              id={`${id}-model`}
              providers={providers}
              value={value.modelId ? legacyModelId(value.modelId) : null}
              onValueChange={(modelId) =>
                onChange({ modelId: modelId ? coreModelId(modelId) : '' })
              }
              labels={labels}
              inherit={{
                label: t('form.modelDefault'),
                description: agentModel
                  ? t('form.modelInheritNamed', { agent: agent?.name, model: agentModel.name })
                  : t('form.modelInheritHint'),
              }}
            />
          </Field>
          <Field label={t('form.maxRun')} htmlFor={`${id}-max`}>
            <Select
              id={`${id}-max`}
              value={String(value.maxMinutes)}
              onValueChange={(minutes) => onChange({ maxMinutes: Number(minutes) })}
              options={times.map((count) => ({
                value: String(count),
                label: t('form.minutes', { count }),
              }))}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('form.overlap')} htmlFor={`${id}-overlap`}>
            <Select
              id={`${id}-overlap`}
              value={overlap}
              onValueChange={(next) =>
                onChange({ [section]: { ...value[section], overlap: next } })
              }
              options={(['skip', 'queue'] as const).map((policy) => ({
                value: policy,
                label: t(`overlap.${policy}`),
              }))}
            />
          </Field>
          <Field label={t('form.maxRunsPerHour')} htmlFor={`${id}-rate`}>
            <Select
              id={`${id}-rate`}
              value={String(value.maxRunsPerHour)}
              onValueChange={(count) => onChange({ maxRunsPerHour: Number(count) })}
              options={rates.map((count) => ({ value: String(count), label: String(count) }))}
            />
          </Field>
        </div>
        <HostSelect value={value.hostId} onValueChange={(hostId) => onChange({ hostId })} />
        {agent ? (
          <HostCliNote
            agentId={coreEntityId('agt', agent.id) as `agt_${string}`}
            hostId={value.hostId}
          />
        ) : null}
        <PrecheckFields value={value} onChange={onChange} />
        <HostPanel automation={automation} hostId={value.hostId} />
      </div>
    </Collapsible>
  );
}
