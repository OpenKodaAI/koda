import { watchConversationFlags } from './conversation-flags';
import { useSidebarStore } from './sidebar-store';

/** Projects the Core's conversation flags into the sidebar store (L30 §5.9 row 24). */
export function connectSidebarFlags(): () => void {
  return watchConversationFlags((flags) =>
    useSidebarStore.getState().applyConversationFlags(flags),
  );
}
