import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { DiffFile } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { useSyntaxTokens } from '../hooks/use-syntax-tokens';
import { useChangesStore, type DiffMode } from '../store/changes-store';
import { DiffHeader } from './DiffHeader';
import { NoteComposer } from './NoteComposer';
import { SplitDiff } from './SplitDiff';
import type { DiffInteraction, NoteTarget } from './types';
import { UnifiedDiff } from './UnifiedDiff';

export interface DiffViewerProps {
  file: DiffFile;
  /** Stable id of this file's content, for the highlight cache. */
  cacheKey: string;
  userName: string;
  /** Notes and threads anchored to a line. */
  renderNotes?: (side: 'old' | 'new', line: number) => ReactNode;
  /** Enables the hover "+" on lines. */
  onAddNote?: (side: 'old' | 'new', line: number, body: string) => Promise<boolean>;
  onPublish?: (side: 'old' | 'new', line: number, body: string) => Promise<boolean>;
  editor?: { worktreeId: string; revealOnly: boolean };
  onPrev?: () => void;
  onNext?: () => void;
  className?: string;
}

/**
 * A file's diff with a fixed header. Switching unified ↔ split keeps the first visible line at the
 * same place on screen. Remount (key by path) to reset collapsed hunks and an open composer.
 */
export function DiffViewer({
  file,
  cacheKey,
  userName,
  renderNotes,
  onAddNote,
  onPublish,
  editor,
  onPrev,
  onNext,
  className,
}: DiffViewerProps) {
  const { t } = useTranslation('code');
  const mode = useChangesStore((state) => state.diffMode);
  const wrap = useChangesStore((state) => state.wrap);
  const setDiffMode = useChangesStore((state) => state.setDiffMode);
  const toggleWrap = useChangesStore((state) => state.toggleWrap);
  const tokens = useSyntaxTokens(cacheKey, file);
  const [composer, setComposer] = useState<NoteTarget | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingAnchor = useRef<{ anchor: string; offset: number } | null>(null);

  const captureAnchor = () => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    const top = viewport.getBoundingClientRect().top;
    for (const row of viewport.querySelectorAll<HTMLElement>('[data-anchor]')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top) {
        const anchor = row.dataset.anchor?.split(' ')[0];
        if (anchor) pendingAnchor.current = { anchor, offset: rect.top - top };
        return;
      }
    }
  };

  useLayoutEffect(() => {
    const pending = pendingAnchor.current;
    const viewport = scrollRef.current;
    if (!pending || !viewport) return;
    pendingAnchor.current = null;
    const row = viewport.querySelector<HTMLElement>(`[data-anchor~="${pending.anchor}"]`);
    if (!row) return;
    const delta = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    viewport.scrollTop += delta - pending.offset;
  }, [mode, wrap]);

  const changeMode = (next: DiffMode) => {
    captureAnchor();
    setDiffMode(next);
  };

  const interaction: DiffInteraction = {
    canNote: !!onAddNote,
    composer,
    openComposer: setComposer,
    renderNotes,
    renderComposer: (target) => (
      <NoteComposer
        userName={userName}
        line={target.line}
        onCancel={() => setComposer(null)}
        onPublish={onPublish ? (body) => onPublish(target.side, target.line, body) : undefined}
        onSubmit={(body) => onAddNote?.(target.side, target.line, body) ?? Promise.resolve(false)}
      />
    ),
  };

  const toggleHunk = (hunk: number) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(hunk)) next.delete(hunk);
      else next.add(hunk);
      return next;
    });

  const Body = mode === 'split' ? SplitDiff : UnifiedDiff;

  return (
    <section
      className={cn('@container flex min-h-0 min-w-0 flex-col', className)}
      aria-label={file.path}
    >
      <DiffHeader
        file={file}
        mode={mode}
        editor={editor}
        wrap={wrap}
        onModeChange={changeMode}
        onToggleWrap={() => {
          captureAnchor();
          toggleWrap();
        }}
        onPrev={onPrev}
        onNext={onNext}
      />
      <div
        ref={scrollRef}
        data-diff-mode={mode}
        className="@container/diff min-h-0 flex-1 overflow-auto"
      >
        {file.truncated && <p className="p-3 text-sm text-warning">{t('diff.truncated')}</p>}
        {file.binary ? (
          <p className="p-3 text-sm text-fg-muted">{t('diff.binary')}</p>
        ) : (
          <Body
            file={file}
            tokens={tokens}
            wrap={wrap}
            collapsed={collapsed}
            onToggleHunk={toggleHunk}
            interaction={interaction}
          />
        )}
      </div>
    </section>
  );
}
