import {
  Bot,
  CalendarClock,
  Inbox,
  MessageSquare,
  TextQuote,
  VolumeX,
  Webhook,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { Field, Input } from '@/design-system/primitives';
import { useConversationViews, useProviderViews, type AgentView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useAgentSkills } from '../data/use-agent-skills';
import type { AutomationDetail } from '../data/use-automations';
import type { AutomationDraft, DestinationKind, TriggerKind } from '../lib/draft';
import { AdvancedFields } from './AdvancedFields';
import { AgentPicker } from './AgentPicker';
import { DestinationFields } from './DestinationFields';
import { FormSection } from './FormSection';
import { PromptField } from './PromptField';
import { WhenFields } from './WhenFields';

const whenIcons: Record<TriggerKind, LucideIcon> = {
  schedule: CalendarClock,
  event: Zap,
  webhook: Webhook,
};
const whereIcons: Record<DestinationKind, LucideIcon> = {
  conversation: MessageSquare,
  inbox: Inbox,
  none: VolumeX,
};

export interface AutomationFormProps {
  draft: AutomationDraft;
  onChange: (patch: Partial<AutomationDraft>) => void;
  agents: AgentView[];
  /** The saved row; absent while a new one is written. */
  automation?: AutomationDetail;
  className?: string;
}

/** Name, then When · Who · What · Where, then Advanced. Used by the detail page and the dialog. */
export function AutomationForm({
  draft,
  onChange,
  agents,
  automation,
  className,
}: AutomationFormProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const conversations = useConversationViews().data ?? [];
  const providers = useProviderViews().data ?? [];
  const agent = agents.find((item) => item.coreId === draft.agentId);
  const skills = useAgentSkills(agent);
  const When = whenIcons[draft.triggerKind];
  const Where = whereIcons[draft.destination.kind];

  return (
    <div className={cn('flex flex-col gap-7', className)}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <Field label={t('form.name')} htmlFor={`${id}-name`}>
          <Input
            id={`${id}-name`}
            value={draft.name}
            onChange={(event) => onChange({ name: event.target.value })}
            placeholder={t('newDialog.untitled')}
          />
        </Field>
        <Field label={t('form.description')} htmlFor={`${id}-description`}>
          <Input
            id={`${id}-description`}
            value={draft.description}
            onChange={(event) => onChange({ description: event.target.value })}
            placeholder={t('form.descriptionPlaceholder')}
          />
        </Field>
      </div>
      <div className="flex flex-col">
        <FormSection title={t('form.when')} mark={<When strokeWidth={1.75} />}>
          <WhenFields draft={draft} automation={automation} onChange={onChange} />
        </FormSection>
        <FormSection
          title={t('form.who')}
          mark={
            agent ? (
              <AgentAvatar
                agent={agent}
                size="sm"
                showStatus={false}
                animated={false}
                label={null}
              />
            ) : (
              <Bot strokeWidth={1.75} />
            )
          }
        >
          <AgentPicker
            agents={agents}
            value={draft.agentId}
            onChange={(agentId) => onChange({ agentId })}
          />
          {agents.length > 0 ? null : (
            <p className="text-sm text-fg-muted">
              {t('form.noAgents')}{' '}
              <Link to="/agents" className="font-medium text-fg underline underline-offset-2">
                {t('form.openAgents')}
              </Link>
            </p>
          )}
        </FormSection>
        <FormSection title={t('form.what')} mark={<TextQuote strokeWidth={1.75} />}>
          <PromptField
            value={draft.prompt}
            onChange={(prompt) => onChange({ prompt })}
            agents={agents}
            skills={skills}
          />
        </FormSection>
        <FormSection title={t('form.where')} mark={<Where strokeWidth={1.75} />}>
          <DestinationFields
            value={draft.destination}
            conversations={conversations}
            onChange={(destination) => onChange({ destination })}
          />
        </FormSection>
      </div>
      <AdvancedFields
        value={draft}
        automation={automation}
        providers={providers}
        agent={agent}
        onChange={onChange}
      />
    </div>
  );
}
