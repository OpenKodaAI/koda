import { useTranslation } from 'react-i18next';
import { ModelIcon } from '@/design-system/brands';
import { EffortPill, KeyValue, SectionHeader } from '@/design-system/primitives';
import { legacyModelId, useProviderViews, type AgentView, type CoreAutomation } from '@/services';
import { useAgentSkills } from '../data/use-agent-skills';
import { useEffortLabels } from '@/shared/models';
import { PromptText } from './PromptText';

export interface AutomationSummaryProps {
  automation: CoreAutomation;
  agents: AgentView[];
}

/** Right panel of the detail page: the saved instructions with their tokens, model and effort. */
export function AutomationSummary({ automation, agents }: AutomationSummaryProps) {
  const { t } = useTranslation('automations');
  const agent = agents.find((item) => item.coreId === automation.agentId);
  const skills = useAgentSkills(agent);
  const effortLabels = useEffortLabels();
  const providers = useProviderViews();
  const modelId = automation.modelId ? legacyModelId(automation.modelId) : agent?.modelId;
  const found = (providers.data ?? [])
    .flatMap((provider) => provider.models.map((model) => ({ provider, model })))
    .find((entry) => entry.model.id === modelId);

  return (
    <div className="flex flex-col gap-4 p-3 pb-0">
      <section>
        <SectionHeader title={t('panel.instructions')} />
        <PromptText
          text={automation.prompt}
          agents={agents}
          skills={skills}
          className="px-2 text-fg-secondary"
        />
      </section>
      <section>
        <SectionHeader title={t('panel.runsWith')} />
        <KeyValue
          className="px-2"
          items={[
            {
              label: t('panel.model'),
              value: found ? (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ModelIcon
                    model={found.model.slug}
                    provider={found.provider.brand}
                    size={14}
                    label={null}
                    color
                    className="shrink-0"
                  />
                  <span className="truncate">{found.model.name}</span>
                </span>
              ) : (
                '—'
              ),
            },
            {
              label: t('panel.effort'),
              value: agent ? (
                <EffortPill effort={agent.effort} label={effortLabels[agent.effort]} />
              ) : (
                '—'
              ),
            },
          ]}
        />
      </section>
    </div>
  );
}
