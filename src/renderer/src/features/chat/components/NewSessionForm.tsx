import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, Field, Input, Select } from '@/design-system/primitives';
import { HostSelect, LOCAL_HOST } from '@/features/hosts';
import { HostCliNote } from '@/features/providers';
import { coreEntityId, legacyEntityId, useAgentViews, useCommand } from '@/services';

/**
 * A conversation that works on a host (L24b §9). The direct chat of an agent runs on this computer,
 * so a host is only chosen when a conversation starts.
 */
export function NewSessionForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation('chat');
  const navigate = useNavigate();
  const agents = useAgentViews().data ?? [];
  const create = useCommand('conversations.create');
  const [picked, setAgent] = useState<string>();
  const [title, setTitle] = useState('');
  const [hostId, setHost] = useState(LOCAL_HOST);
  const agent = agents.find(({ id }) => id === picked) ?? agents[0];
  const pending = create.state === 'pending';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!agent || pending) return;
    const made = await create.run({
      kind: 'session',
      agentIds: [coreEntityId('agt', agent.id) as `agt_${string}`],
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(hostId === LOCAL_HOST ? {} : { hostId: hostId as `hst_${string}` }),
    });
    if (!made) return;
    onDone();
    void navigate(`/chat/${legacyEntityId(made.id)}`);
  };
  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <Field label={t('session.agent')}>
        <Select
          value={agent?.id ?? ''}
          onValueChange={setAgent}
          options={agents.map((row) => ({
            value: row.id,
            label: row.name,
            icon: <AgentAvatar agent={row} size="sm" label={null} />,
          }))}
        />
      </Field>
      <HostSelect value={hostId} onValueChange={setHost} />
      {agent ? (
        <HostCliNote
          agentId={coreEntityId('agt', agent.id) as `agt_${string}`}
          hostId={hostId}
          onLeave={onDone}
        />
      ) : null}
      <Field label={t('session.title')} optional optionalLabel={t('common:optional')}>
        <Input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" variant="primary" loading={pending} disabled={!agent}>
          {t('session.start')}
        </Button>
      </div>
    </form>
  );
}
