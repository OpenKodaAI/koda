import { Fragment } from 'react';
import type { DiffFile, DiffLine } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { hunkWordHighlights } from '../lib/diff-model';
import type { HunkTokens } from '../lib/highlight';
import { DiffCode } from './DiffCode';
import { hiddenBefore } from './hunk-gaps';
import { HunkSeparator } from './HunkSeparator';
import { LineGutter } from './LineGutter';
import { NotesRow } from './NotesRow';
import { sameTarget, type DiffInteraction, type NoteTarget } from './types';

export interface UnifiedDiffProps {
  file: DiffFile;
  tokens: HunkTokens | null;
  wrap: boolean;
  collapsed: ReadonlySet<number>;
  onToggleHunk: (hunk: number) => void;
  interaction: DiffInteraction;
}

const rowTone: Record<DiffLine['kind'], string> = {
  add: 'bg-diff-add',
  del: 'bg-diff-del',
  context: 'hover:bg-hover',
};

/** One column of code with old and new line numbers. */
export function UnifiedDiff({
  file,
  tokens,
  wrap,
  collapsed,
  onToggleHunk,
  interaction,
}: UnifiedDiffProps) {
  const gaps = hiddenBefore(file.hunks);
  return (
    <div
      className="grid w-max min-w-full"
      style={{
        gridTemplateColumns: `3rem 3rem 1.25rem ${wrap ? 'minmax(0,1fr)' : 'minmax(max-content,1fr)'}`,
        width: wrap ? '100%' : undefined,
      }}
    >
      {file.hunks.map((hunk, h) => {
        const words = hunkWordHighlights(hunk);
        return (
          <Fragment key={h}>
            <HunkSeparator
              header={hunk.header}
              hidden={gaps[h] ?? 0}
              collapsed={collapsed.has(h)}
              onToggle={() => onToggleHunk(h)}
            />
            {collapsed.has(h)
              ? null
              : hunk.lines.map((line, index) => {
                  const target: NoteTarget =
                    line.kind === 'del'
                      ? { hunk: h, side: 'old', line: line.oldNumber ?? 0 }
                      : { hunk: h, side: 'new', line: line.newNumber ?? 0 };
                  const notes = interaction.renderNotes?.(target.side, target.line);
                  const composing = sameTarget(interaction.composer, target);
                  const add = interaction.canNote
                    ? () => interaction.openComposer(target)
                    : undefined;
                  return (
                    <Fragment key={index}>
                      <div
                        data-anchor={`${h}:${index}`}
                        className={cn(
                          'group/row col-span-full grid grid-cols-subgrid',
                          rowTone[line.kind],
                        )}
                      >
                        <LineGutter
                          number={line.oldNumber}
                          onAddNote={line.kind === 'del' ? add : undefined}
                        />
                        <LineGutter
                          number={line.newNumber}
                          onAddNote={line.kind === 'del' ? undefined : add}
                        />
                        <span
                          aria-hidden
                          className={cn(
                            'text-center font-mono text-xs leading-5 select-none',
                            line.kind === 'add'
                              ? 'text-success'
                              : line.kind === 'del'
                                ? 'text-danger'
                                : 'text-fg-faint',
                          )}
                        >
                          {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
                        </span>
                        <DiffCode
                          line={line}
                          tokens={tokens?.[h]?.[index]}
                          ranges={words.get(index)}
                          wrap={wrap}
                        />
                      </div>
                      {notes || composing ? (
                        <NotesRow>
                          {notes}
                          {composing ? interaction.renderComposer(target) : null}
                        </NotesRow>
                      ) : null}
                    </Fragment>
                  );
                })}
          </Fragment>
        );
      })}
    </div>
  );
}
