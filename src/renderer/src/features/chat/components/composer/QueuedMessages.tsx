import { Clock3, Send, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Presence, fadeUp, useVariants } from '@/design-system/motion';
import { IconButton } from '@/design-system/primitives';
import { promoteRun, removeQueuedRun, useChatStore } from '../model';
import { useChat } from '../chat-context';
import { NeedsHost } from '../NeedsHost';
import { MentionText } from '../mention/MentionText';

/**
 * Messages typed while the agent was busy, waiting their turn above the composer. The next one is a
 * row; the ones behind it are a number that opens them.
 */
export function QueuedMessages() {
  const { t } = useTranslation('chat');
  const { conversation } = useChat();
  const queue = useChatStore((state) => state.chats[conversation.id]?.queue);
  const variants = useVariants(fadeUp);
  const [open, setOpen] = useState(false);
  if (!queue || queue.length === 0) return null;
  const behind = queue.length - 1;

  return (
    <div className="max-h-44 overflow-y-auto rounded-2xl bg-raised py-1 shadow-float">
      <Presence>
        {(open ? queue : queue.slice(0, 1)).map((item, index) => (
          <motion.div
            key={item.id}
            variants={variants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="flex h-9 items-center gap-2 pr-1.5 pl-3 text-sm"
          >
            <Clock3 strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
            <span className="shrink-0 text-xs text-fg-muted max-md:sr-only">
              {t('composer.queued')}
            </span>
            <span className="min-w-0 flex-1 truncate text-fg-secondary">
              {item.text ? (
                <MentionText text={item.text} />
              ) : (
                t('composer.attachmentsOnly', { count: item.attachmentCount })
              )}
            </span>
            {index === 0 && behind > 0 ? (
              <button
                type="button"
                aria-expanded={open}
                aria-label={t('composer.queuedMore', { count: behind })}
                onClick={() => setOpen((value) => !value)}
                className="h-6 shrink-0 rounded-full bg-hover px-2 text-xs text-fg-secondary tabular transition-colors hover:text-fg touch:h-8 touch:px-3"
              >
                {open ? t('pending.hide') : `+${behind}`}
              </button>
            ) : null}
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
