import { Clock3, Send, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Presence, fadeUp, useVariants } from '@/design-system/motion';
import { IconButton } from '@/design-system/primitives';
import { promoteRun, removeQueuedRun, useChatStore } from '../model';
import { useChat } from '../chat-context';
import { NeedsHost } from '../NeedsHost';
import { MentionText } from '../mention/MentionText';

/** Messages typed while the agent was busy, waiting their turn above the composer. */
export function QueuedMessages() {
  const { t } = useTranslation('chat');
  const { conversation } = useChat();
  const queue = useChatStore((state) => state.chats[conversation.id]?.queue);
  const variants = useVariants(fadeUp);

  return (
    <div className="flex flex-col gap-1.5">
      <Presence>
        {queue?.map((item) => (
          <motion.div
            key={item.id}
            layout
            variants={variants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface pr-1 pl-3 text-sm"
          >
            <Clock3 strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
            <span className="shrink-0 text-xs text-fg-muted">{t('composer.queued')}</span>
            <span className="min-w-0 flex-1 truncate text-fg-secondary">
              {item.text ? (
                <MentionText text={item.text} />
              ) : (
                t('composer.attachmentsOnly', { count: item.attachmentCount })
              )}
            </span>
            <NeedsHost>
              <IconButton
                label={t('composer.sendNow')}
                size="sm"
                onClick={() => void promoteRun(item.id)}
              >
                <Send strokeWidth={1.75} />
              </IconButton>
            </NeedsHost>
            <IconButton
              label={t('common:actions.remove')}
              size="sm"
              onClick={() => void removeQueuedRun(item.id)}
            >
              <X strokeWidth={1.75} />
            </IconButton>
          </motion.div>
        ))}
      </Presence>
    </div>
  );
}
