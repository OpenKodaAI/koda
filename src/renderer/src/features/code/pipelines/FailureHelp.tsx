import { History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AvatarAgent } from '@/design-system/mascots';
import { Button } from '@/design-system/primitives';
import type { PipelineView as Pipeline } from '@/services/code';
import { HandoffAvatar } from '../shared/HandoffAvatar';
import { ActiveExplanation, ExplainFailure } from './ExplainFailure';
import type { useAttemptExplanation } from './use-attempt-explanation';

export interface FailureHelpProps {
  pipeline: Pipeline;
  agentId?: string;
  agent?: AvatarAgent & { name: string };
  explanation: ReturnType<typeof useAttemptExplanation>;
  /** No agent looks after this project's pipelines yet. */
  onChoose: () => void;
}

/** Why a run failed: ask the agent, open what was already explained, then the explanation itself. */
export function FailureHelp({ pipeline, agentId, agent, explanation, onChoose }: FailureHelpProps) {
  const { t } = useTranslation('code');
  const { opened } = explanation;
  const saved = pipeline.failureSummary;
  return (
    <>
      <div className="-ml-2 flex flex-wrap items-center gap-1">
        {agentId || !saved ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<HandoffAvatar agent={agent} />}
            loading={explanation.pending}
            onClick={() => (agentId ? void explanation.explain() : onChoose())}
          >
            {!agentId
              ? t('pipelines.chooseToExplain')
              : agent
                ? t('pipelines.explain', { name: agent.name })
                : t('pipelines.explainFailure')}
          </Button>
        ) : null}
        {saved && !opened && (
          <Button
            size="sm"
            variant="ghost"
            icon={<History strokeWidth={1.75} />}
            onClick={() => explanation.openSaved()}
          >
            {t('pipelines.saved')}
          </Button>
        )}
      </div>
      {opened?.id ? (
        <ActiveExplanation
          id={opened.id}
          key={opened.id}
          agentId={agentId}
          onClose={explanation.close}
        />
      ) : opened && saved ? (
        <ExplainFailure agentId={agentId} summary={saved} onClose={explanation.close} />
      ) : null}
    </>
  );
}
