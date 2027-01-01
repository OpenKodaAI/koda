import { useEffect, useState } from 'react';
import { coreEntityId, useQuery } from '@/services';
import { useTimeouts } from '@/shared/hooks/use-timeouts';
import { useChat } from '../chat-context';

/** Typing pauses this long before the Core is asked (one query per word, not per key). */
export const SEARCH_DEBOUNCE_MS = 250;

/**
 * `search.inConversation` for what was typed (L25 §3.1): the Core's hits only, newest first and
 * highlighted by it. Nothing is searched locally: a Core that does not serve it
 * answers "Coming soon".
 */
export function useMessageSearch(query: string) {
  const { conversation } = useChat();
  const { later } = useTimeouts();
  const [settled, setSettled] = useState('');
  const text = query.trim();

  useEffect(() => {
    if (text === '') return;
    return later(() => setSettled(text), SEARCH_DEBOUNCE_MS);
  }, [text, later]);

  const hits = useQuery(
    'search.inConversation',
    {
      conversationId: coreEntityId('cnv', conversation.id) as `cnv_${string}`,
      q: settled,
    },
    { enabled: text !== '' && settled !== '' },
  );
  return { hits, waiting: text !== '' && text !== settled };
}
