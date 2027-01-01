import { X } from 'lucide-react';
import { useReducer } from 'react';
import { legacyEntityId, useStream } from '@/services';
import { applyExplanation, initial } from './explanation';
import { useTranslation } from 'react-i18next';
import { AgentAvatar } from '@/design-system/mascots';
import { IconButton } from '@/design-system/primitives';
import { Reveal, TypingDots } from '@/design-system/motion';
import { useAgents } from '../hooks/use-agents';
import { Markdown } from '../shared/Markdown';

export interface ExplainFailureProps {
  summary?: string;
  agentId?: string;
  onClose: () => void;
}

export function ActiveExplanation({ id, ...props }: ExplainFailureProps & { id: string }) {
  const [state, dispatch] = useReducer(applyExplanation, initial);
  useStream('code.explanation', { explanationId: id }, dispatch);
  return (
    <ExplainFailure
      {...props}
      summary={state.text}
      thinking={state.thinking}
      failed={state.failed}
    />
  );
}
export function ExplainFailure({
  summary,
  agentId,
  onClose,
  thinking,
  failed,
}: ExplainFailureProps & { thinking?: boolean; failed?: boolean }) {
  const { t } = useTranslation('code');
  const agents = useAgents();
  const agent = agentId ? agents.byId.get(legacyEntityId(agentId)) : undefined;
  return (
    <div className="flex animate-fade-up gap-3 rounded-lg border border-ai-line bg-ai-soft p-3">
      {agent ? (
        <AgentAvatar
          agent={agent}
          mood={thinking ? 'thinking' : 'speaking'}
          size="md"
          showStatus={false}
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-sm font-medium text-fg">{agent?.name}</span>
          <span className="text-ai">{t('pipelines.explanation')}</span>
        </div>
        {failed && (
          <p role="alert" className="text-danger">
            {t('load.failed')}
          </p>
        )}
        {thinking ? (
          <TypingDots
            className="mt-1 text-ai"
            label={t('pipelines.explaining', { name: agent?.name ?? '' })}
          />
        ) : null}
        {summary && (
          <Reveal>
            <Markdown>{summary}</Markdown>
          </Reveal>
        )}
      </div>
      <IconButton
        size="sm"
        label={t('common:actions.close')}
        onClick={onClose}
        className="-mt-1 -mr-1"
      >
        <X strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}
