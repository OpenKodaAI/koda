import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Mascot } from '@/design-system/mascots';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { useChatStore } from '../store/chat-store';
import { useChat } from './chat-context';
import { composerInputId } from './composer/Composer';

const suggestionKeys = ['a', 'b', 'c', 'd'] as const;

/** First-run state of a conversation: the agent, what it does, and a few starters. */
export function EmptyConversation() {
  const { t } = useTranslation('chat');
  const { conversation, lead } = useChat();
  const item = useVariants(listItem);
  const name =
    conversation.kind === 'channel' ? `#${conversation.title}` : (lead?.name ?? conversation.title);

  const fill = (text: string) => {
    useChatStore.getState().setDraft(conversation.id, text);
    requestAnimationFrame(() => {
      const input = document.getElementById(composerInputId(conversation.id));
      if (input instanceof HTMLTextAreaElement) {
        input.focus();
        input.setSelectionRange(text.length, text.length);
      }
    });
  };

  return (
    <div className="flex flex-1 items-center justify-center overflow-y-auto px-6 py-10">
      <motion.div
        variants={stagger()}
        initial="hidden"
        animate="visible"
        className="flex max-w-lg flex-col items-center text-center"
      >
        {lead ? (
          <motion.div variants={item}>
            <Mascot spec={lead.mascot} mood="idle" size="2xl" label={lead.name} />
          </motion.div>
        ) : null}
        <motion.h2 variants={item} className="mt-5 text-2xl font-semibold text-fg">
          {conversation.kind === 'session'
            ? t('empty.titleSession', { name: conversation.title })
            : t('empty.title', { name })}
        </motion.h2>
        <motion.p variants={item} className="mt-2 text-sm text-fg-muted">
          {conversation.kind === 'session'
            ? t('empty.descriptionSession', { name: lead?.name })
            : lead?.description}
        </motion.p>
        <motion.div variants={item} className="mt-6 flex flex-wrap justify-center gap-2">
          {suggestionKeys.map((key) => {
            const text = t(`empty.suggestions.${conversation.kind}.${key}`);
            return (
              <button
                key={key}
                type="button"
                onClick={() => fill(text)}
                className="rounded-full border border-line bg-surface px-3.5 py-1.5 text-sm text-fg-secondary transition-[background-color,color,transform] duration-(--duration-fast) hover:bg-hover hover:text-fg active:scale-[0.97]"
              >
                {text}
              </button>
            );
          })}
        </motion.div>
      </motion.div>
    </div>
  );
}
