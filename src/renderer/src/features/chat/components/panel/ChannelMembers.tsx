import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ConfirmDialog,
  IconButton,
  Menu,
  MenuItem,
  SectionHeader,
} from '@/design-system/primitives';
import { coreEntityId, legacyEntityId, runCommand, useQuery, type InputOf } from '@/services';
import { useChat } from '../chat-context';
import { MemberRow } from './MemberRow';

type MemberInput = InputOf<'channels.addMember'>;
type MemberCommand = 'channels.addMember' | 'channels.removeMember' | 'channels.setLead';

const MEMBERS_MAX = 12;

/** Who is in the channel and who leads, with the changes of L19 §5.5. */
export function ChannelMembers() {
  const { t } = useTranslation('chat');
  const { conversation, agents, agentById, readOnly } = useChat();
  const conversationId = coreEntityId('cnv', conversation.id) as MemberInput['conversationId'];
  const query = useQuery('channels.members', { conversationId });
  const [leaving, setLeaving] = useState<{ id: string; name: string }>();
  const members =
    query.data?.map(({ agentId, role }) => ({ id: legacyEntityId(agentId), role })) ??
    conversation.agentIds.map((id) => ({
      id,
      role: id === conversation.leadAgentId ? ('lead' as const) : ('member' as const),
    }));
  const known = query.status === 'ready' && !readOnly;
  const outside = agents.filter(({ id }) => !members.some((member) => member.id === id));
  // A refusal is a toast with the text of its code; the list comes from the Core.
  const change = async (path: MemberCommand, id: string) => {
    const agentId = coreEntityId('agt', id) as MemberInput['agentId'];
    await runCommand(path, { conversationId, agentId }).catch(() => undefined);
  };

  return (
    <section className="flex flex-col gap-0.5">
      <SectionHeader
        title={t('panel.members')}
        count={members.length}
        actions={
          known && outside.length > 0 ? (
            <Menu
              align="end"
              trigger={
                <IconButton
                  size="sm"
                  label={
                    members.length < MEMBERS_MAX
                      ? t('channel.add')
                      : t('channel.full', { max: MEMBERS_MAX })
                  }
                  disabled={members.length >= MEMBERS_MAX}
                >
                  <UserPlus strokeWidth={1.75} />
                </IconButton>
              }
            >
              {outside.map(({ id, name }) => (
                <MenuItem key={id} onSelect={() => void change('channels.addMember', id)}>
                  {name}
                </MenuItem>
              ))}
            </Menu>
          ) : undefined
        }
      />
      {members.map(({ id, role }) => (
        <MemberRow
          key={id}
          id={id}
          agent={agentById(id)}
          lead={role === 'lead'}
          onLead={known ? () => void change('channels.setLead', id) : undefined}
          onRemove={known ? (name) => setLeaving({ id, name }) : undefined}
        />
      ))}
      <ConfirmDialog
        open={leaving !== undefined}
        onOpenChange={(open) => !open && setLeaving(undefined)}
        title={t('channel.removeTitle', {
          name: leaving?.name,
          channel: conversation.title,
        })}
        description={t('channel.removeDescription')}
        confirmLabel={t('channel.remove')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={async () => {
          if (leaving) await change('channels.removeMember', leaving.id);
        }}
      />
    </section>
  );
}
