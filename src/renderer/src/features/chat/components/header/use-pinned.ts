import { useState } from 'react';
import { setPinned } from '../model';
import { useChat } from '../chat-context';

/** Whether the conversation is pinned, changed at once and put back when the Core refuses. */
export function usePinned() {
  const { conversation } = useChat();
  const [pinned, setLocal] = useState(conversation.pinned ?? false);
  const toggle = () => {
    const next = !pinned;
    setLocal(next);
    void setPinned(conversation.id, next).then((saved) => {
      if (!saved) setLocal(!next);
    });
  };
  return { pinned, toggle };
}
