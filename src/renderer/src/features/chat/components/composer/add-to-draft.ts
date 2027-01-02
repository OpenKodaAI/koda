import { useChatStore } from '../../store/chat-store';
import { composerInputId } from './Composer';

/** Puts words after what is in the composer and goes there. Nothing is sent. */
export function addToDraft(conversationId: string, text: string): void {
  const store = useChatStore.getState();
  const typed = (store.chats[conversationId]?.draft ?? '').trimEnd();
  const draft = typed ? `${typed}\n${text}` : text;
  store.setDraft(conversationId, draft);
  requestAnimationFrame(() => {
    const input = document.getElementById(composerInputId(conversationId));
    if (!(input instanceof HTMLTextAreaElement)) return;
    input.focus();
    input.setSelectionRange(draft.length, draft.length);
  });
}
