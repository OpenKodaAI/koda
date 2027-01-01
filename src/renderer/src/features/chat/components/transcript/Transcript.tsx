import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ComingSoon, ScrollArea } from '@/design-system/primitives';
import type { Message } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { clockNow } from '@/shared/live';
import { useChatColumn } from '../../lib/use-chat-column';
import { isLeading, joinsMessage, refreshTranscript, useChatStore } from '../model';
import { useChat } from '../chat-context';
import { EmptyConversation } from '../EmptyConversation';
import { PreviousSessions } from './PreviousSessions';
import { HistoryStart } from './HistoryStart';
import { JumpToLatest } from './JumpToLatest';
import { LiveRows } from './TranscriptRows';
import { ListeningRow, NextRow } from './GroupRows';
import { ThinkingRow } from './ThinkingRow';

function TranscriptStart({
  root,
  empty,
}: {
  root: RefObject<HTMLDivElement | null>;
  empty?: boolean;
}) {
  const { conversation } = useChat();
  const chat = useChatStore((state) => state.chats[conversation.id]);
  return (
    <>
      {chat?.load === 'error' ? (
        <ComingSoon
          errorKey="core.unavailable"
          onRetry={() => void refreshTranscript(conversation.id)}
        />
      ) : null}
      {!empty ? <HistoryStart root={root} /> : null}
      {chat?.nextCursor === null ? <PreviousSessions conversationId={chat.coreId} /> : null}
      {empty ? <EmptyConversation /> : null}
    </>
  );
}

const EMPTY: Message[] = [];
const NEAR_BOTTOM = 56;

/** Where the messages end. The slack under them only lets a person scroll past the floating rows. */
const endOf = (element: HTMLElement) =>
  element.scrollHeight - (element.querySelector<HTMLElement>('[data-slack]')?.offsetHeight ?? 0);

/** Brings the last line into view. It never goes back over what the person scrolled further. */
function toEnd(element: HTMLElement): void {
  element.scrollTop = Math.max(element.scrollTop, endOf(element) - element.clientHeight);
}

/** The scrolling message column. Sticks to the bottom while content streams in, unless you scroll up. */
export function Transcript({ empty }: { empty?: boolean }) {
  const { conversation, agentById, members } = useChat();
  const chat = useChatStore((state) => state.chats[conversation.id]);
  const next = (chat?.next ?? []).flatMap((id) => agentById(id) ?? []);
  const messages = chat?.messages ?? EMPTY;
  const awaited = chat?.awaiting ? agentById(chat.activeAgentId) : undefined;
  const column = useChatColumn();

  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [seen, setSeen] = useState(messages.length);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (element) toEnd(element);
  }, []);

  useEffect(() => {
    const element = viewport.current;
    const inner = content.current;
    if (!element || !inner) return;
    const observer = new ResizeObserver(() => {
      if (stick.current && !isLeading()) toEnd(element);
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  // Older messages arrive in front: keep what is on screen where it was.
  const first = messages[0]?.id;
  const anchor = useRef({ first, height: 0 });
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const before = anchor.current;
    if (before.first !== undefined && first !== before.first && before.height > 0) {
      const prepended = messages.findIndex((message) => message.id === before.first) > 0;
      if (prepended) element.scrollTop += element.scrollHeight - before.height;
    }
    anchor.current = { first, height: element.scrollHeight };
  });

  // Sending a message always brings you back to the bottom.
  const last = messages.at(-1);
  useEffect(() => {
    const element = viewport.current;
    if (!element || last?.author.kind !== 'user') return;
    stick.current = true;
    toEnd(element);
  }, [last]);

  const onScroll = () => {
    const element = viewport.current;
    if (!element) return;
    const bottom = endOf(element) - element.scrollTop - element.clientHeight < NEAR_BOTTOM;
    stick.current = bottom;
    setAtBottom(bottom);
    if (bottom) setSeen(messages.length);
  };

  const jump = () => {
    const element = viewport.current;
    if (!element) return;
    stick.current = true;
    element.scrollTo({ top: endOf(element) - element.clientHeight, behavior: 'smooth' });
  };

  return (
    <>
      <ScrollArea className="min-h-0 flex-1" viewportRef={viewport} onScroll={onScroll}>
        <div
          ref={content}
          role="log"
          // Rows that come back while a person scrolls are not new, so they are not read aloud.
          aria-live={atBottom ? 'polite' : 'off'}
          aria-relevant="additions"
          className={cn(
            'mx-auto flex w-full flex-col gap-4 px-6 pt-2 pb-16 max-md:px-4',
            empty && 'min-h-full',
            column,
          )}
        >
          <TranscriptStart root={viewport} empty={empty} />
          <LiveRows
            viewport={viewport}
            messages={messages}
            streamingId={chat?.streamingId}
            hasEarlier={chat?.nextCursor != null}
          />
          {awaited ? (
            <ThinkingRow
              agent={awaited}
              continued={last !== undefined && joinsMessage(last, awaited.id, clockNow())}
            />
          ) : null}
          {chat?.listening ? <ListeningRow agents={members} /> : null}
          {next.length > 0 ? <NextRow agents={next} /> : null}
        </div>
        {/* The strip at the end of the messages has room for one floating row; this is for the rest. */}
        <div data-slack aria-hidden className="h-[max(0px,calc(var(--dock-cover,0px)-4rem))]" />
      </ScrollArea>
      <JumpToLatest visible={!atBottom && messages.length > seen} onClick={jump} />
    </>
  );
}
