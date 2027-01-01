import { Fragment } from 'react';
import type { DiffFile, DiffLine } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { hunkWordHighlights, toSplitRows, type WordRange } from '../lib/diff-model';
import type { HunkTokens, SyntaxToken } from '../lib/highlight';
import { DiffCode } from './DiffCode';
import { hiddenBefore } from './hunk-gaps';
import { HunkSeparator } from './HunkSeparator';
import { LineGutter } from './LineGutter';
import { NotesRow } from './NotesRow';
import { sameTarget, type DiffInteraction, type NoteTarget } from './types';

export interface SplitDiffProps {
  file: DiffFile;
  tokens: HunkTokens | null;
  wrap: boolean;
  collapsed: ReadonlySet<number>;
  onToggleHunk: (hunk: number) => void;
  interaction: DiffInteraction;
}

/** Old on the left, new on the right; changes aligned row by row. */
export function SplitDiff({ file, tokens, collapsed, onToggleHunk, interaction }: SplitDiffProps) {
  const gaps = hiddenBefore(file.hunks);
  // Side by side always wraps: two half-width panes cannot share one horizontal scroll.
  return (
    <div
      className="grid w-full"
      style={{ gridTemplateColumns: '3rem 1.25rem minmax(0,1fr) 3rem 1.25rem minmax(0,1fr)' }}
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
              : toSplitRows(hunk).map((row, index) => {
                  const left: NoteTarget | null = row.left?.oldNumber
                    ? { hunk: h, side: 'old', line: row.left.oldNumber }
                    : null;
                  const right: NoteTarget | null = row.right?.newNumber
                    ? { hunk: h, side: 'new', line: row.right.newNumber }
                    : null;
                  // Context rows carry the same line on both sides: notes attach to the new side.
                  const context = row.left?.kind === 'context';
                  const leftNotes =
                    left && !context ? interaction.renderNotes?.('old', left.line) : null;
                  const rightNotes = right ? interaction.renderNotes?.('new', right.line) : null;
                  const composeLeft = left && !context && sameTarget(interaction.composer, left);
                  const composeRight = right && sameTarget(interaction.composer, right);
                  const anchors = [row.leftIndex, row.rightIndex]
                    .filter((i) => i !== undefined)
                    .map((i) => `${h}:${i}`)
                    .join(' ');
                  return (
                    <Fragment key={index}>
                      <div data-anchor={anchors} className="col-span-full grid grid-cols-subgrid">
                        <Half
                          line={row.left}
                          number={row.left?.oldNumber}
                          tokens={
                            row.leftIndex === undefined ? undefined : tokens?.[h]?.[row.leftIndex]
                          }
                          ranges={
                            row.leftIndex === undefined ? undefined : words.get(row.leftIndex)
                          }
                          wrap
                          onAddNote={
                            interaction.canNote && left && !context
                              ? () => interaction.openComposer(left)
                              : undefined
                          }
                        />
                        <Half
                          line={row.right}
                          number={row.right?.newNumber}
                          tokens={
                            row.rightIndex === undefined ? undefined : tokens?.[h]?.[row.rightIndex]
                          }
                          ranges={
                            row.rightIndex === undefined ? undefined : words.get(row.rightIndex)
                          }
                          wrap
                          divider
                          onAddNote={
                            interaction.canNote && right
                              ? () => interaction.openComposer(right)
                              : undefined
                          }
                        />
                      </div>
                      {leftNotes || rightNotes || composeLeft || composeRight ? (
                        <NotesRow>
                          {leftNotes}
                          {composeLeft && left ? interaction.renderComposer(left) : null}
                          {rightNotes}
                          {composeRight && right ? interaction.renderComposer(right) : null}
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

interface HalfProps {
  line?: DiffLine;
  number?: number;
  tokens?: SyntaxToken[];
  ranges?: WordRange[];
  wrap: boolean;
  divider?: boolean;
  onAddNote?: () => void;
}

/** One side of a split row (three grid cells wrapped in a subgrid). */
function Half({ line, number, tokens, ranges, wrap, divider, onAddNote }: HalfProps) {
  const tone = !line
    ? 'bg-inset/50'
    : line.kind === 'add'
      ? 'bg-diff-add'
      : line.kind === 'del'
        ? 'bg-diff-del'
        : 'hover:bg-hover';
  return (
    <div
      className={cn(
        'group/row col-span-3 grid grid-cols-subgrid',
        tone,
        divider && 'border-l border-line',
      )}
    >
      <LineGutter number={number} onAddNote={onAddNote} />
      <span
        aria-hidden
        className={cn(
          'text-center font-mono text-xs leading-5 select-none',
          line?.kind === 'add'
            ? 'text-success'
            : line?.kind === 'del'
              ? 'text-danger'
              : 'text-fg-faint',
        )}
      >
        {line?.kind === 'add' ? '+' : line?.kind === 'del' ? '−' : ''}
      </span>
      {line ? <DiffCode line={line} tokens={tokens} ranges={ranges} wrap={wrap} /> : <span />}
    </div>
  );
}
