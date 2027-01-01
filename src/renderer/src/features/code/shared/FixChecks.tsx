import { useTranslation } from 'react-i18next';
import { Button, toast } from '@/design-system/primitives';
import { legacyEntityId, useCommand } from '@/services';
import { projectInput, useProject } from '@/services/code';
import { useAgents } from '../hooks/use-agents';
import { HandoffAvatar } from './HandoffAvatar';
import { CommandError } from './CommandError';

type Props = {
  repoId: string;
  number?: number;
  pipelineId?: string;
  checkIds: string[];
  agentId?: string;
  /** The one filled action of its region. */
  primary?: boolean;
};
export function FixChecks({ repoId, number, pipelineId, checkIds, agentId, primary }: Props) {
  const { t } = useTranslation('code');
  const fix = useCommand('code.fixChecks');
  const agents = useAgents();
  const project = useProject(repoId);
  // The live worktree session has priority, so leave resolution to Core for an unknown agent.
  const id = agentId ?? (pipelineId ? project.data?.ciAgentId : undefined);
  const agent = id ? agents.byId.get(legacyEntityId(id)) : undefined;
  async function submit() {
    const result = await fix.run({
      ...projectInput(repoId),
      ...(number ? { number } : {}),
      ...(pipelineId ? { pipelineId } : {}),
      checkIds,
      ...(agentId ? { agentId } : {}),
    });
    if (result) toast({ title: t('checks.started'), tone: 'success' });
  }
  return (
    <>
      <Button
        size={primary ? 'md' : 'sm'}
        variant={primary ? 'primary' : 'secondary'}
        loading={fix.state === 'pending'}
        disabled={!checkIds.length || checkIds.length > 1000}
        icon={<HandoffAvatar agent={agent} />}
        onClick={() => void submit()}
      >
        {agent ? t('checks.fixWith', { name: agent.name }) : t('checks.fix')}
      </Button>
      <CommandError error={fix.error} />
    </>
  );
}
