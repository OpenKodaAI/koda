import { useCallback } from 'react';
import type { Agent, Message, MessageBlock } from '@/domain';
import { approvalFacts } from '@/shared/lib/approval-facts';
import { cn } from '@/shared/lib/cn';
import {
  useChatStore,
  answerDecision,
  canAnswer,
  cancelOf,
  canUndo,
  retryMessage,
  submitForm,
} from '../model';
import { FreeContext } from '../context/FreeContext';
import { BlockRenderer, type BlockAnswers } from '../blocks';
import { addToDraft } from '../composer/add-to-draft';
import { useActivityDetail } from '../blocks/use-activity';
import { shownBlocks } from '../../lib/activity';
import { useChat } from '../chat-context';
import { StreamingText } from './StreamingText';

/** Decisions and forms in the transcript answer through the Core, as the pending card does. */
const answers: BlockAnswers = {
  decide: answerDecision,
  submit: submitForm,
  cancelOf,
  canAnswer,
  undoable: canUndo,
  expiresAt: (id) => approvalFacts(id)?.expiresAt,
};

const UNSAID: MessageBlock = {
  type: 'error',
  title: '',
  detail: '',
  retryable: true,
  message: { key: 'run.answer_failed' },
};

export interface AgentBlocksProps {
  message: Message;
  agent?: Agent;
  streaming: boolean;
  /** An earlier version of the answer: it can be read, and nothing in it can be answered. */
  past?: boolean;
  className?: string;
}

/** An agent message's blocks as open content (no bubble); streaming text gets a caret. */
export function AgentBlocks({
  message,
  agent,
  streaming,
  past = false,
  className,
}: AgentBlocksProps) {
  const { conversation, ...chat } = useChat();
  const readOnly = chat.readOnly || past;
  const active = useChatStore((state) => state.chats[conversation.id]?.asOf?.sessionId);
  // An older answer is retried from its toolbar, which first says that what follows goes with it.
  const canRetry = useChatStore((state) => {
    const chat = state.chats[conversation.id];
    return !readOnly && !!chat && !chat.busy && chat.messages.at(-1)?.id === message.id;
  });
  const compact = useActivityDetail() === 'compact';
  // An answer that failed before its reason was kept in the message (L06 §5.11).
  const unsaid =
    message.status === 'failed' && !message.blocks.some(({ type }) => type === 'error');
  const compose = useCallback(
    (text: string) => addToDraft(conversation.id, text),
    [conversation.id],
  );
  const context = {
    conversationId: conversation.id,
    messageId: message.id,
    sessionId: message.sessionId ?? (!readOnly && streaming ? active : undefined),
    agentId: agent?.id,
    retry: canRetry ? async () => (await retryMessage(message.id)) !== undefined : undefined,
    freeContext: canRetry ? <FreeContext /> : undefined,
    compose: readOnly ? undefined : compose,
    answers: readOnly ? undefined : answers,
  };

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {shownBlocks(message.blocks, compact).map(({ key, block, index, last }) => {
        if (block.type === 'text' && streaming && last) {
          return <StreamingText key={key} text={block.markdown} />;
        }
        if (readOnly && (block.type === 'decision' || block.type === 'form')) {
          return (
            <fieldset key={key} disabled className="min-w-0">
              <BlockRenderer block={block} context={context} />
            </fieldset>
          );
        }
        return (
          <div key={key} className="min-w-0">
            <BlockRenderer block={block} context={context} index={index} />
          </div>
        );
      })}
      {unsaid ? <BlockRenderer block={UNSAID} context={context} /> : null}
    </div>
  );
}
