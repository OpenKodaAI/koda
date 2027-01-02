import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { legacyEntityId, toolTitle, type OutputOf } from '@/services';
import { useMessageText } from '../store/use-agents';

export type FeedItem = OutputOf<'agents.activity'>['items'][number];

export interface FeedText {
  text: string;
  /** Why a run failed, when the words of that error need nothing that the row does not have. */
  detail?: string;
  href?: string;
}

/**
 * One row of an agent's feed in the reader's language (L10 §5.6.4). The Core gives codes for what
 * has a name in both languages: how a routine ended, a built-in state of the board, an error.
 */
export function useFeedText(): (item: FeedItem) => FeedText {
  const { t, i18n } = useTranslation();
  const message = useMessageText();
  return useCallback(
    ({ summary, ref }: FeedItem) => {
      const params = { ...summary.params };
      const name = (key: string, code: unknown) =>
        i18n.exists(`${key}.${String(code)}`) ? t(`${key}.${String(code)}`) : String(code);
      if ('outcome' in params) params.outcome = name('automations:run', params.outcome);
      if (typeof params.tool === 'string') params.tool = toolTitle(params.tool);
      if (params.status === '') params.status = name('tasks:status', params.state);
      const reason = 'code' in params ? `errors:${String(params.code)}` : undefined;
      const detail = reason && i18n.exists(reason) ? t(reason) : undefined;
      const id = ref ? legacyEntityId(ref.id) : '';
      return {
        text: message({ key: summary.key, params }),
        ...(detail && !detail.includes('{{') ? { detail } : {}),
        ...(ref?.type === 'conversation' ? { href: `/chat/${id}` } : {}),
        ...(ref?.type === 'task' ? { href: `/tasks/${id}` } : {}),
      };
    },
    [t, i18n, message],
  );
}
