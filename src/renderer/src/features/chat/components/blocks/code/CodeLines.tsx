import { cn } from '@/shared/lib/cn';
import type { HighlightedLines } from './highlighter';

/** Token colors come from Shiki's per-theme CSS variables. */
const TOKEN = 'text-(--shiki-light) dark:text-(--shiki-dark)';

export interface CodeLinesProps {
  lines: string[];
  highlighted?: HighlightedLines;
  lineNumbers: boolean;
  className?: string;
}

/** The monospace body of a code block. Plain text until highlighting arrives. */
export function CodeLines({ lines, highlighted, lineNumbers, className }: CodeLinesProps) {
  const gutter = String(lines.length).length;
  return (
    <pre
      className={cn(
        'overflow-x-auto bg-inset py-3 font-mono [font-feature-settings:normal] text-xs leading-5 text-fg-secondary [font-variant-ligatures:none]',
        className,
      )}
    >
      <code className="grid min-w-max">
        {lines.map((line, index) => (
          <span key={index} className="flex pr-4">
            {lineNumbers ? (
              <span
                aria-hidden
                className="sticky left-0 shrink-0 bg-inset pr-4 pl-4 text-right text-fg-faint tabular select-none"
                style={{ width: `calc(${gutter}ch + 2.25rem)` }}
              >
                {index + 1}
              </span>
            ) : (
              <span className="w-4 shrink-0" aria-hidden />
            )}
            <span className="whitespace-pre">
              {highlighted?.[index]
                ? highlighted[index].map((token, i) => (
                    <span key={i} className={TOKEN} style={token.style}>
                      {token.content}
                    </span>
                  ))
                : line || ' '}
              {highlighted?.[index]?.length === 0 ? ' ' : null}
            </span>
          </span>
        ))}
      </code>
    </pre>
  );
}
