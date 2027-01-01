import { useTranslation } from 'react-i18next';
import { InPageBar, usePageBar } from '@/shared/layout';
import { Badge } from '@/design-system/primitives';
import { coreEntityId, useQuery } from '@/services';
import {
  SessionWarning,
  RuntimeGuarantee,
  useRuntimePolicy,
  type RuntimeTarget,
} from '@/features/providers';
import { useChatTarget } from '../use-chat-target';
import { useChat } from '../chat-context';
import { ChannelTitle } from './ChannelTitle';
import { DmTitle } from './DmTitle';
import { HeaderActions } from './HeaderActions';
import { SessionTitle } from './SessionTitle';

/** 48px header: who or what the conversation is with, live status, and actions. */
export function ChatHeader() {
  const { conversation } = useChat();
  const target = useChatTarget();
  const bar = usePageBar();
  const title = (
    <>
      {conversation.kind === 'dm' ? <DmTitle /> : null}
      {conversation.kind === 'channel' ? <ChannelTitle /> : null}
      {conversation.kind === 'session' ? <SessionTitle /> : null}
      <FinishedMark />
      {target && <ChatGuarantee target={target} brief={bar !== null} />}
      <SessionWarning
        conversationId={conversation.id}
        sessionId={target?.sessionId}
        header={conversation}
      />
    </>
  );
  if (bar)
    return (
      <InPageBar
        title={<div className="@container flex min-w-0 flex-1 items-center gap-2.5">{title}</div>}
        actions={<HeaderActions />}
      />
    );
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 pr-3 pl-5">
      <div className="@container flex min-w-0 flex-1 items-center gap-2.5">{title}</div>
      <HeaderActions />
    </header>
  );
}

/** A finished session says so; a message to it opens it again (L06 §4.3). */
function FinishedMark() {
  const { t } = useTranslation('chat');
  const { conversation } = useChat();
  const { data } = useQuery('conversations.get', {
    id: coreEntityId('cnv', conversation.id) as `cnv_${string}`,
  });
  return data?.conversation.status === 'finished' ? <Badge>{t('header.isFinished')}</Badge> : null;
}

function ChatGuarantee({ target, brief }: { target: RuntimeTarget; brief: boolean }) {
  const policy = useRuntimePolicy(target);
  const mark = <RuntimeGuarantee policy={policy} compact />;
  // Weak protection keeps its words. Otherwise the shield is enough: it opens what is covered.
  const words = policy.view && !['full', 'partial'].includes(policy.view.guarantee);
  // The bar of a phone has room for a warning and not for the shield.
  if (brief && !words) return null;
  return words ? mark : <span className="@container flex w-9 shrink-0">{mark}</span>;
}
