import { Command } from 'cmdk';
import { useMemo, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { platform } from '@/shared/lib/platform';
import { useTabs } from '@/shared/layout';
import { usePaletteSections, type PaletteRow } from '../hooks/use-palette-sections';
import { useResultsCrossfade } from '../hooks/use-results-crossfade';
import { useSearchData } from '../hooks/use-search-data';
import type { SearchItem } from '../lib/results';
import { parseScope, type Scope } from '../lib/scope';
import { directChatHref, openQuickSearch, useSearchStore } from '../store';
import { LoadingRows } from './LoadingRows';
import { NoResults } from './NoResults';
import { ResultSections } from './ResultSections';
import { SearchFooter } from './SearchFooter';
import { SearchHints } from './SearchHints';
import { SearchInputRow } from './SearchInputRow';

export interface SearchPaletteProps {
  /** Closes the dialog. */
  onDone: () => void;
}

/** The palette body: input, grouped results with animated height, footer hints. */
export function SearchPalette({ onDone }: SearchPaletteProps) {
  const { t } = useTranslation('search');
  const navigate = useNavigate();
  const mode = useSearchStore((state) => state.mode);
  const data = useSearchData();
  const [input, setInput] = useState('');
  const [scope, setScope] = useState<Scope | null>(() => useSearchStore.getState().initialScope);
  const [active, setActive] = useState('');
  const { sections, loading, failed, retry } = usePaletteSections(data, input, scope);
  const results = useResultsCrossfade<HTMLDivElement>(input.trim(), scope);

  const { rows, sectionOf, first } = useMemo(() => {
    const rows = new Map<string, PaletteRow>();
    const sectionOf = new Map<string, string>();
    for (const section of sections) {
      for (const row of section.rows) {
        rows.set(row.value, row);
        sectionOf.set(row.value, section.id);
      }
      if (section.more) sectionOf.set(`more:${section.id}`, section.id);
    }
    return { rows, sectionOf, first: sections[0]?.rows[0]?.value ?? '' };
  }, [sections]);
  const current = sectionOf.has(active) ? active : first;
  const activeSection = sections.find((section) => section.id === sectionOf.get(current));

  const changeScope = (next: Scope | null) => {
    setScope(next);
    setActive('');
  };

  const changeInput = (next: string) => {
    const parsed = parseScope(next, scope);
    if (parsed.scope !== scope) setScope(parsed.scope);
    setInput(parsed.query);
    setActive('');
  };

  const pick = (item: SearchItem, newTab = false) => {
    onDone();
    const href = (mode === 'new-chat' && directChatHref(item.id)) || item.href;
    if (href) {
      if (newTab || mode === 'new-tab') useTabs.getState().open(href);
      void navigate(href);
    } else {
      item.run?.({ navigate });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const mod = platform === 'mac' ? event.metaKey : event.ctrlKey;
    if (event.key === 'Enter' && mod) {
      event.preventDefault();
      const row = rows.get(current);
      if (row) pick(row.item, true);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      if (event.shiftKey) changeScope(null);
      else if (activeSection?.scope) changeScope(activeSection.scope);
    } else if (event.key === 'Backspace' && !input && scope) {
      event.preventDefault();
      changeScope(null);
    }
  };

  const searching = input.trim() !== '' || scope !== null;
  const empty = sections.length === 0 && searching;

  return (
    <Command
      shouldFilter={false}
      loop
      value={current}
      onValueChange={setActive}
      onKeyDown={onKeyDown}
      label={t('title')}
      className="flex min-h-0 flex-col"
    >
      <SearchInputRow
        value={input}
        onValueChange={changeInput}
        scope={scope}
        mode={mode}
        onClearScope={() => changeScope(null)}
      />
      <Command.List
        label={t('resultsLabel')}
        className="h-(--cmdk-list-height) max-h-[420px] overflow-y-auto overscroll-contain transition-[height] duration-180 ease-out motion-reduce:transition-none"
      >
        <div ref={results} className="py-1">
          {failed ? (
            <p role="alert" className="flex gap-2 px-3 py-1 text-xs text-fg-muted">
              {t('unavailable')}
              <button type="button" className="underline" onClick={() => void retry()}>
                {t('common:actions.retry')}
              </button>
            </p>
          ) : null}
          {loading && empty ? (
            <LoadingRows />
          ) : empty && failed ? null : empty && !input.trim() ? (
            <p className="px-5 py-6 text-center text-sm text-fg-muted">
              {t('typeToSearch', { scope: t(`scopes.${scope ?? 'commands'}`) })}
            </p>
          ) : empty ? (
            <NoResults
              query={input.trim()}
              lead={data.lead}
              onAsk={() => {
                if (!data.lead) return openQuickSearch('new-chat');
                onDone();
                void navigate(directChatHref(`agent:${data.lead.id}`) ?? '/', {
                  state: { draft: input },
                });
              }}
            />
          ) : (
            <ResultSections
              sections={sections}
              activeSection={activeSection?.id}
              onPick={pick}
              onScope={changeScope}
            />
          )}
          {!searching ? <SearchHints /> : null}
        </div>
      </Command.List>
      <SearchFooter />
    </Command>
  );
}
