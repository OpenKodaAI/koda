import {
  Copy,
  CornerUpLeft,
  Ellipsis,
  GitFork,
  History,
  Link2,
  RotateCcw,
  Volume2,
  Settings2,
  Trash2,
} from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  ConfirmDialog,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  toast,
} from '@/design-system/primitives';
import type { Message } from '@/domain';
import { runCommand, coreEntityId } from '@/services';
import { cn } from '@/shared/lib/cn';
import {
  deleteMessage,
  forkFrom,
  messageText,
  reactTo,
  retryMessage,
  useChatStore,
} from '../model';
import { useVoiceCapabilities } from '../composer/use-chat-uploads';
import { useChat } from '../chat-context';
import { NeedsHost } from '../NeedsHost';
import { RewindDialog } from './RewindDialog';
import { ReactionPicker } from './ReactionPicker';

export interface MessageToolbarProps {
  message: Message;
}

/** Floating actions at a message's top right: Reply, React, Copy, Retry (agents), more. */
export function MessageToolbar({ message }: MessageToolbarProps) {
  const { t } = useTranslation('chat');
  const { conversation, readOnly } = useChat();
  const [pinnedOpen, setPinnedOpen] = useState(0);
  const navigate = useNavigate();
  const busy = useChatStore((state) => state.chats[conversation.id]?.busy ?? false);
  const isLast = useChatStore(
    (state) => state.chats[conversation.id]?.messages.at(-1)?.id === message.id,
  );
  const [confirm, setConfirm] = useState<'retry' | 'rewind' | null>(null);
  const store = useChatStore.getState;
  const { data: capabilities } = useVoiceCapabilities();
  const [speaking, setSpeaking] = useState(false);
  const spoken = message.blocks
    .flatMap((b) => (b.type === 'text' ? [b.markdown] : b.type === 'code' ? [b.code] : []))
    .join('\n')
    .trim();
  const canSpeak =
    !!capabilities?.speech &&
    !speaking &&
    message.blocks.length < 200 &&
    !!spoken &&
    spoken.length <= 4000 &&
    !message.streaming;
  const speak = () => {
    if (!canSpeak) return;
    setSpeaking(true);
    void runCommand('voice.speak', { messageId: message.id as `msg_${string}` })
      .catch(() => undefined)
      .finally(() => setSpeaking(false));
  };
  const [retrying, setRetrying] = useState(false);
  const retry = () => {
    if (retrying) return;
    setRetrying(true);
    void retryMessage(message.id).finally(() => setRetrying(false));
  };
  const isAgent = message.author.kind === 'agent';
  const id = conversation.id;

  const track = (open: boolean) => setPinnedOpen((count) => Math.max(0, count + (open ? 1 : -1)));

  const copy = () => {
    void navigator.clipboard?.writeText(messageText(message));
    toast({ title: t('toolbar.copied'), tone: 'success', duration: 1800 });
  };

  const copyLink = () => {
    void navigator.clipboard?.writeText(
      `koda://chat/${coreEntityId('cnv', id)}?message=${message.id}`,
    );
    toast({ title: t('toolbar.linkCopied'), duration: 1800 });
  };

  // A message that its host does not have can be answered, linked or forked by nobody yet.
  if (readOnly || message.pending)
    return (
      <div className="absolute -top-4 right-2 z-10 flex items-center rounded-lg bg-overlay p-0.5 opacity-0 shadow-md group-focus-within/message:opacity-100 group-hover/message:opacity-100 touch:static touch:hidden touch:bg-transparent touch:p-0 touch:shadow-none group-focus-within/message:touch:flex">
        <IconButton label={t('common:actions.copy')} size="xs" onClick={copy}>
          <Copy strokeWidth={1.75} />
        </IconButton>
        {message.pending ? null : (
          <IconButton label={t('toolbar.copyLink')} size="xs" onClick={copyLink}>
            <Link2 strokeWidth={1.75} />
          </IconButton>
        )}
      </div>
    );

  return (
    <div
      className={cn(
        'absolute -top-4 right-2 z-10 flex items-center rounded-lg bg-overlay p-0.5 shadow-md',
        'pointer-events-none opacity-0 transition-opacity duration-(--duration-fast)',
        'group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100 group-hover/message:pointer-events-auto group-hover/message:opacity-100',
        pinnedOpen > 0 && 'pointer-events-auto opacity-100',
        // Under the finger it is a line of the message: always for the last answer, where it is
        // looked for, and for another message after a tap on it.
        'touch:static touch:-ml-2 touch:gap-1 touch:bg-transparent touch:p-0 touch:pt-1 touch:shadow-none',
        isLast && isAgent
          ? 'touch:pointer-events-auto touch:opacity-100'
          : pinnedOpen === 0 && 'touch:group-not-focus-within/message:hidden',
      )}
    >
      <IconButton
        label={t('toolbar.reply')}
        size="xs"
        onClick={() => store().setReplyTo(id, message.id)}
      >
        <CornerUpLeft strokeWidth={1.75} />
      </IconButton>
      <NeedsHost>
        <ReactionPicker
          onPick={(emoji) => {
            const mine = message.reactions?.find((reaction) => reaction.emoji === emoji)?.mine;
            void reactTo(message.id, emoji, !mine);
          }}
          onOpenChange={track}
        />
      </NeedsHost>
      <IconButton label={t('common:actions.copy')} size="xs" onClick={copy}>
        <Copy strokeWidth={1.75} />
      </IconButton>
      {isAgent ? (
        <HostGate waits={isLast}>
          <IconButton
            label={t('common:actions.retry')}
            size="xs"
            onClick={() => (isLast ? retry() : setConfirm('retry'))}
            disabled={busy || retrying}
          >
            <RotateCcw strokeWidth={1.75} />
          </IconButton>
        </HostGate>
      ) : null}
      <Menu
        align="end"
        onOpenChange={track}
        trigger={
          <IconButton label={t('common:actions.more')} size="xs">
            <Ellipsis strokeWidth={1.75} />
          </IconButton>
        }
      >
        <MenuItem icon={<Link2 strokeWidth={1.75} />} onSelect={copyLink}>
          {t('toolbar.copyLink')}
        </MenuItem>
        <MenuItem icon={<Volume2 strokeWidth={1.75} />} disabled={!canSpeak} onSelect={speak}>
          {t('dictation.read')}
        </MenuItem>
        {!capabilities?.speech ? (
          <MenuItem
            icon={<Settings2 strokeWidth={1.75} />}
            onSelect={() => void navigate('/settings/providers')}
          >
            {t('dictation.connectSpeech')}
          </MenuItem>
        ) : null}
        {/* Fork and rewind are the Core's (L06 §5.6); the web demo's mock Core serves both. */}
        <HostGate waits={conversation.kind !== 'session'} className="flex flex-col">
          <MenuItem
            icon={<GitFork strokeWidth={1.75} />}
            onSelect={() =>
              void forkFrom(message.id).then((forked) => forked && navigate(`/chat/${forked}`))
            }
          >
            {t('toolbar.fork')}
          </MenuItem>
        </HostGate>
        <NeedsHost className="flex flex-col">
          <MenuItem icon={<History strokeWidth={1.75} />} onSelect={() => setConfirm('rewind')}>
            {t('toolbar.rewind')}
          </MenuItem>
        </NeedsHost>
        <MenuSeparator />
        <MenuItem
          icon={<Trash2 strokeWidth={1.75} />}
          tone="danger"
          onSelect={() => void deleteMessage(message.id)}
        >
          {t('toolbar.delete')}
        </MenuItem>
      </Menu>
      <ConfirmDialog
        open={confirm === 'retry'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t('toolbar.retryTitle')}
        description={t('toolbar.retryDescription')}
        confirmLabel={t('common:actions.retry')}
        cancelLabel={t('common:actions.cancel')}
        tone="neutral"
        onConfirm={retry}
      />
      {confirm === 'rewind' ? (
        <RewindDialog conversationId={id} messageId={message.id} close={() => setConfirm(null)} />
      ) : null}
    </div>
  );
}

/** A retry of the last answer and a fork of a chat wait here for the host. The others need it. */
function HostGate({ waits, ...props }: { waits: boolean } & ComponentProps<typeof NeedsHost>) {
  return waits ? props.children : <NeedsHost {...props} />;
}
