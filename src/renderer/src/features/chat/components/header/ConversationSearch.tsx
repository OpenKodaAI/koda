import { Search } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ComingSoon,
  IconButton,
  Popover,
  PopoverClose,
  SearchInput,
  Spinner,
  Timestamp,
} from '@/design-system/primitives';
import { splitByRanges } from '@/services';
import { useSearchParams } from 'react-router';
import { useMessageSearch } from './use-message-search';

/** Find a message in this conversation with the Core's search and jump to it. */
export function ConversationSearch() {
  const { t } = useTranslation('chat');
  const [, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const { hits, waiting } = useMessageSearch(query);
  const items = hits.data?.items ?? [];

  return (
    <Popover
      align="end"
      className="w-80 p-2"
      trigger={
        <IconButton label={t('header.search')}>
          <Search strokeWidth={1.75} />
        </IconButton>
      }
    >
      <SearchInput
        value={query}
        onValueChange={setQuery}
        placeholder={t('header.searchPlaceholder')}
        aria-label={t('header.search')}
        autoFocus
      />
      {query.trim() ? (
        <div className="mt-2 flex flex-col">
          {hits.status === 'unavailable' ? (
            <ComingSoon />
          ) : hits.status === 'error' ? (
            <ComingSoon errorKey={hits.error?.code ?? 'core.internal'} onRetry={hits.refetch} />
          ) : waiting || hits.status === 'loading' ? (
            <div
              className="flex justify-center py-4"
              role="status"
              aria-label={t('header.searching')}
            >
              <Spinner className="size-4 text-fg-muted" />
            </div>
          ) : items.length === 0 ? (
            <p className="px-2 py-4 text-center text-sm text-fg-muted">
              {t('common:state.noResults')}
            </p>
          ) : (
            items.map((hit) => (
              <PopoverClose asChild key={hit.messageId}>
                <button
                  type="button"
                  onClick={() => setParams({ message: hit.messageId })}
                  className="flex flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-hover"
                >
                  <span className="text-xs font-medium text-fg-secondary">
                    <Timestamp date={hit.at} />
                  </span>
                  <span className="line-clamp-2 text-sm text-fg-secondary">
                    {splitByRanges(
                      hit.snippet,
                      hit.ranges.map(([start, end]) => [start, end] as [number, number]),
                    ).map((segment, index) =>
                      segment.match ? (
                        <mark key={index} className="bg-transparent font-medium text-fg">
                          {segment.text}
                        </mark>
                      ) : (
                        <span key={index}>{segment.text}</span>
                      ),
                    )}
                  </span>
                </button>
              </PopoverClose>
            ))
          )}
          {hits.data?.nextCursor && !waiting ? (
            <p className="px-2 pt-1 text-xs text-fg-muted">{t('header.searchNewest')}</p>
          ) : null}
        </div>
      ) : null}
    </Popover>
  );
}
