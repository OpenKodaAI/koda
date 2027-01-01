import type { DiffHunk } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { hunkSegments } from './word-diff';

const rowTone = {
  add: 'bg-diff-add',
  del: 'bg-diff-del',
  context: '',
} as const;

const signTone = {
  add: 'text-success',
  del: 'text-danger',
  context: 'text-transparent',
} as const;

export interface DiffHunkViewProps {
  hunk: DiffHunk;
}

/** One unified hunk: header, then old/new numbers, sign and content with word emphasis. */
export function DiffHunkView({ hunk }: DiffHunkViewProps) {
  const segments = hunkSegments(hunk.lines);
  return (
    <>
      <div className="flex h-7 items-center bg-info-soft/60 px-3 font-mono text-2xs text-fg-muted">
        <span className="truncate">{hunk.header}</span>
      </div>
      {hunk.lines.map((line, index) => (
        <div key={index} className={cn('flex', rowTone[line.kind])}>
          <span
            aria-hidden
            className="w-10 shrink-0 pr-2 text-right text-fg-faint tabular select-none"
          >
            {line.oldNumber ?? ''}
          </span>
          <span
            aria-hidden
            className="w-10 shrink-0 pr-2 text-right text-fg-faint tabular select-none"
          >
            {line.newNumber ?? ''}
          </span>
          <span
            className={cn('w-5 shrink-0 text-center select-none', signTone[line.kind])}
            aria-label={line.kind === 'context' ? undefined : line.kind === 'add' ? '+' : '-'}
          >
            {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
          </span>
          <span className="pr-4 whitespace-pre text-fg">
            {segments[index]
              ? segments[index].map((segment, i) =>
                  segment.changed ? (
                    <mark
                      key={i}
                      className={cn(
                        'rounded-xs text-inherit',
                        line.kind === 'add' ? 'bg-diff-add-strong' : 'bg-diff-del-strong',
                      )}
                    >
                      {segment.text}
                    </mark>
                  ) : (
                    <span key={i}>{segment.text}</span>
                  ),
                )
              : line.content || ' '}
          </span>
        </div>
      ))}
    </>
  );
}
