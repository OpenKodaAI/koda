import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Message } from '@/domain';
import { readAloud, useReading, useSystemVoice } from '@/features/voice';
import { runCommand } from '@/services';
import { useVoiceCapabilities } from '../composer/use-chat-uploads';

/** What a model reads in one call (L14 §5.5). A voice of the system has no such end. */
const MODEL_LIMIT = 4000;

/** Reading a message aloud: with a connected model, else with a voice of the system. */
export function useReadMessage(message: Message) {
  const { i18n } = useTranslation();
  const { data: capabilities } = useVoiceCapabilities();
  const [asking, setAsking] = useState(false);
  const systemVoice = useSystemVoice(i18n.language);
  const reading = useReading() === message.id;
  const byModel = !!capabilities?.speech;
  const words = message.blocks
    .flatMap((b) => (b.type === 'text' ? [b.markdown] : b.type === 'code' ? [b.code] : []))
    .join('\n')
    .trim();
  const ready =
    !!words &&
    !message.streaming &&
    (!byModel || (!asking && message.blocks.length < 200 && words.length <= MODEL_LIMIT));
  return {
    reading,
    /** Nothing here can read, so the entry leads to where that is set up. */
    missing: !byModel && systemVoice === undefined,
    ready,
    read() {
      if (!ready) return;
      if (!byModel) return readAloud(message.id, words, i18n.language);
      setAsking(true);
      void runCommand('voice.speak', { messageId: message.id as `msg_${string}` })
        .catch(() => undefined)
        .finally(() => setAsking(false));
    },
  };
}
