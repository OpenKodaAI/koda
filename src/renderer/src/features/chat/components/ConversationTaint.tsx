import type { ReactNode } from 'react';
import { useQuery } from '@/services';
import { useChatStore } from '../store/chat-store';
import { ImageTaintContext } from './blocks/media/RemoteImage';

type Taint = 'unknown' | 'clean' | 'tainted';

/**
 * What a remote image may do without a click depends on the taint of the session that wrote it
 * (L03 §5.10, L09 §5.15). Only a `clean` session counts as clean; `exposed` and `tainted` do not,
 * and a Core that does not say (absent) is not clean either.
 */
export function imageTaint(sessionTaint: 'clean' | 'exposed' | 'tainted' | undefined): Taint {
  if (sessionTaint === undefined) return 'unknown';
  return sessionTaint === 'clean' ? 'clean' : 'tainted';
}

/** Provides `ImageTaintContext` from the newest run of the conversation (`RunView.sessionTaint`). */
export function ConversationTaint({
  conversationId,
  children,
}: {
  conversationId: string;
  children: ReactNode;
}) {
  const runId = useChatStore((state) => {
    const ids = Object.keys(state.chats[conversationId]?.transcript.runs ?? {});
    return ids[ids.length - 1];
  });
  const run = useQuery(
    'runs.get',
    { id: (runId ?? 'run_') as `run_${string}` },
    { enabled: runId !== undefined },
  );
  return (
    <ImageTaintContext value={imageTaint(run.data?.sessionTaint)}>{children}</ImageTaintContext>
  );
}
