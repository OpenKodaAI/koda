import type { DiffLine } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { segmentLine, type WordRange } from '../lib/diff-model';
import type { SyntaxToken } from '../lib/highlight';

export interface DiffCodeProps {
  line: DiffLine;
  tokens?: SyntaxToken[];
  ranges?: WordRange[];
  wrap: boolean;
}

/** The code of one diff line: syntax colors, with stronger backgrounds on changed words. */
export function DiffCode({ line, tokens, ranges, wrap }: DiffCodeProps) {
  const segments = segmentLine(tokens ?? [{ content: line.content }], ranges);
  const strong = line.kind === 'add' ? 'bg-diff-add-strong' : 'bg-diff-del-strong';
  return (
    <code
      className={cn(
        'block py-px pr-4 font-mono text-xs leading-5 text-fg',
        wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre',
      )}
    >
      {segments.length === 0 ? ' ' : null}
      {segments.map((segment, index) => (
        <span
          key={index}
          style={segment.color ? { color: segment.color } : undefined}
          className={cn(segment.changed && line.kind !== 'context' && cn(strong, 'rounded-[2px]'))}
        >
          {segment.text}
        </span>
      ))}
    </code>
  );
}
