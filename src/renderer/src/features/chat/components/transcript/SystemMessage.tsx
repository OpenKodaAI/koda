import { useTranslation } from 'react-i18next';
import type { Message } from '@/domain';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useDates } from '@/shared/preferences';
import { SummaryLink } from '../context/SummaryLink';
import { messageText } from '../model';
import { useChat } from '../chat-context';

export interface SystemMessageProps {
  message: Message;
}

/** Quiet centred notice ("Nova joined #launch", "Nova was brought into this chat"). */
export function SystemMessage({ message }: SystemMessageProps) {
  const { t } = useTranslation('chat');
  const { agentById } = useChat();
  const dates = useDates();
  const notice = message.notice;
  const compacted =
    notice?.kind === 'run' && notice.key === 'run.notice.context_compacted'
      ? notice.compactionId
      : undefined;
  const text = () => {
    if (!notice) return messageText(message);
    if (notice.kind === 'agent-joined')
      return t('transcript.broughtIn', {
        name: agentById(notice.agentId)?.name ?? t('transcript.unknownAgent'),
      });
    switch (notice.key) {
      case 'run.notice.context_compacted':
        return t('context.compacted');
      case 'run.notice.context_truncated':
        return t('context.truncated');
      case 'run.notice.context_pruned':
        return t('context.pruned');
      // The Core gives the instant; the zone and the clock are the reader's (L18 §5.8).
      case 'automations.ran_on_host': {
        const { host, at } = notice.params ?? {};
        return translateMessage({
          key: notice.key,
          params: {
            ...(host ? { host } : {}),
            ...(at ? { time: dates.dateTime(String(at)) } : {}),
          },
        });
      }
      default:
        return translateMessage({
          key: notice.key,
          ...(notice.params ? { params: notice.params } : {}),
        });
    }
  };
  return (
    <div data-message-id={message.id} className="text-center text-xs text-fg-muted">
      {text()}
      {compacted ? <SummaryLink compactionId={compacted} /> : null}
    </div>
  );
}
