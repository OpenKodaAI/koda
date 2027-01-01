import { Hash } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, Checkbox, Field, Input, Select, Skeleton } from '@/design-system/primitives';
import {
  coreEntityId,
  legacyEntityId,
  newCommandKey,
  runCommand,
  useAgentViews,
  type InputOf,
} from '@/services';
import { useHold } from '@/shared/hooks/use-hold';

type AgentRef = InputOf<'channels.create'>['leadAgentId'];

/** `CHANNEL_LIMITS` of the Core, which refuses anything else. */
const MEMBERS_MAX = 12;
const TITLE_MAX = 80;

/** A name, who is in it and who leads: `channels.create` is the only way to make one (R4108). */
export function NewChannelForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation('chat');
  const navigate = useNavigate();
  const listId = useId();
  const agents = useAgentViews();
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [lead, setLead] = useState<string>();
  const [pending, setPending] = useState(false);
  const [key, setKey] = useState(newCommandKey);
  const fields = useHold<HTMLDivElement>(pending);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const clean = title.trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '-');
  const chosen = (agents.data ?? []).filter(({ id }) => members.includes(id));
  const leader = chosen.find(({ id }) => id === lead) ?? chosen[0];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!clean || !leader || pending) return;
    const ref = (id: string) => coreEntityId('agt', id) as AgentRef;
    setPending(true);
    try {
      const channel = await runCommand('channels.create', {
        title: clean,
        agentIds: chosen.map(({ id }) => ref(id)),
        leadAgentId: ref(leader.id),
        idempotencyKey: key,
      });
      // Closed while the Core made it: the channel is in the sidebar, and the person is elsewhere.
      if (!shown.current) return;
      onDone();
      navigate(`/chat/${legacyEntityId(channel.id)}`);
    } catch {
      // The data layer said why. The form stays, and a changed form is another command.
      setKey(newCommandKey());
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted">{t('channel.description')}</p>
      <div ref={fields} className="flex flex-col gap-4">
        <Field label={t('channel.name')}>
          <Input
            autoFocus
            value={title}
            maxLength={TITLE_MAX}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t('channel.placeholder')}
            leading={<Hash strokeWidth={1.75} className="size-3.5" />}
          />
        </Field>
        <div role="group" aria-labelledby={listId} className="flex flex-col gap-1.5">
          <span id={listId} className="text-sm font-medium">
            {t('channel.members')}
          </span>
          {agents.status === 'loading' ? <Skeleton lines={3} /> : null}
          {agents.status === 'error' ? (
            <p role="alert" className="text-sm text-fg-muted">
              {t('channel.agentsFailed')}
            </p>
          ) : null}
          {agents.status === 'ready' && agents.data.length === 0 ? (
            <p className="text-sm text-fg-muted">{t('channel.noAgents')}</p>
          ) : null}
          <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
            {(agents.data ?? []).map((agent) => {
              const checked = members.includes(agent.id);
              return (
                <li key={agent.id} className="flex items-center gap-2 rounded-md px-1 py-1">
                  <AgentAvatar agent={agent} size="sm" label={null} />
                  <Checkbox
                    label={agent.name}
                    checked={checked}
                    disabled={!checked && members.length >= MEMBERS_MAX}
                    onCheckedChange={(next) =>
                      setMembers((now) =>
                        next === true ? [...now, agent.id] : now.filter((id) => id !== agent.id),
                      )
                    }
                  />
                </li>
              );
            })}
          </ul>
          {members.length >= MEMBERS_MAX ? (
            <p className="text-xs text-fg-muted">{t('channel.full', { max: MEMBERS_MAX })}</p>
          ) : null}
        </div>
        {leader && chosen.length > 1 ? (
          <Field label={t('channel.lead')} hint={t('channel.leadHint')}>
            <Select
              value={leader.id}
              onValueChange={setLead}
              options={chosen.map(({ id, name }) => ({ value: id, label: name }))}
            />
          </Field>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" variant="primary" disabled={!clean || !leader} loading={pending}>
          {t('common:actions.create')}
        </Button>
      </div>
    </form>
  );
}
