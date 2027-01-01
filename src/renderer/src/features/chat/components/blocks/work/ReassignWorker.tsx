import { useState } from 'react';
import { Button, ComingSoon, Dialog, RadioGroup, Skeleton } from '@/design-system/primitives';
import { useAgentViews } from '@/services';
import { useCommand, useQuery } from '@/services/data/hooks';
import type { InputOf } from '@/services/procedures';
import { useBlocksT } from '../use-blocks-t';

type AgentRef = InputOf<'workers.reassign'>['agentId'];

interface Props {
  worker: InputOf<'workers.stop'>;
  name: string;
  /** The member that has the work now. */
  from: string;
  chat: InputOf<'channels.members'>;
  onClose: () => void;
}

/** Another member takes over with a summary of what was done; this worker ends (L19 §5.7). */
export function ReassignWorker({ worker, name, from, chat, onClose }: Props) {
  const { t } = useBlocksT();
  const members = useQuery('channels.members', { conversationId: chat.conversationId });
  const agents = useAgentViews();
  const [to, setTo] = useState<string>();
  const { run, state } = useCommand('workers.reassign');
  // The list of agents has no archived one, and none of those can take work.
  const options = (members.data ?? []).flatMap(({ agentId }) => {
    const agent = agents.data?.find(({ coreId }) => coreId === agentId);
    return agent && agentId !== from ? [{ value: agentId as string, label: agent.name }] : [];
  });
  const send = async () => {
    if (to && (await run({ ...worker, agentId: to as AgentRef }))) onClose();
  };
  return (
    <Dialog
      open
      busy={state === 'pending'}
      size="sm"
      onOpenChange={(open) => !open && onClose()}
      title={t('worker.reassignTitle', { name })}
      description={t('worker.reassignDescription')}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!to}
            loading={state === 'pending'}
            onClick={() => void send()}
          >
            {t('worker.reassign')}
          </Button>
        </>
      }
    >
      {members.status === 'error' || members.status === 'unavailable' ? (
        <ComingSoon errorKey={members.error?.code} onRetry={members.refetch} />
      ) : members.status === 'loading' || agents.status === 'loading' ? (
        <Skeleton lines={3} />
      ) : options.length === 0 ? (
        <p className="text-sm text-fg-muted">{t('worker.nobodyElse')}</p>
      ) : (
        <RadioGroup
          value={to ?? ''}
          onValueChange={setTo}
          options={options}
          aria-label={t('worker.reassignTo')}
        />
      )}
    </Dialog>
  );
}
