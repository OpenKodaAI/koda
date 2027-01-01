import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/design-system/primitives';
import type { SessionStreamItem } from '@/services';
import { formatTokenCount } from '../../lib/context-usage';

// Only a persisted completion can claim a saving. Replayed events from a reconnect are silent.
export function useCompactionNotices() {
  const { t, i18n } = useTranslation('chat');
  const last = useRef<{ sessionId: string; seq: number } | undefined>(undefined);
  return useCallback(
    (items: readonly SessionStreamItem[]) => {
      for (const item of items) {
        if (
          item.kind !== 'event' ||
          !['context.compacted', 'context.compaction_failed'].includes(item.type)
        )
          continue;
        if (item.sessionId === last.current?.sessionId && item.seq <= last.current.seq) continue;
        last.current = { sessionId: item.sessionId, seq: item.seq };
        const { tokensBefore, tokensAfter, strategy, compactionId, fellBackTo } = item.payload;
        if (typeof compactionId !== 'string') continue;
        const id = 'context-' + compactionId;
        if (item.type === 'context.compaction_failed') {
          toast({
            id,
            title: t(fellBackTo === 'truncate' ? 'context.truncated' : 'context.failed'),
            tone: 'warning',
          });
          continue;
        }
        if (typeof tokensBefore !== 'number' || typeof tokensAfter !== 'number') continue;
        const freed = Math.max(0, tokensBefore - tokensAfter);
        const truncated = strategy === 'truncate';
        toast({
          id,
          title: t(
            truncated
              ? 'context.truncated'
              : strategy === 'prune'
                ? 'context.pruned'
                : 'context.compacted',
          ),
          tone: truncated ? 'warning' : 'success',
          description: t('context.compactedDetail', {
            tokens: formatTokenCount(freed, i18n.language),
          }),
        });
      }
    },
    [t, i18n],
  );
}
