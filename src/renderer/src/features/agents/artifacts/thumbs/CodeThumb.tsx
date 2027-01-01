import { codeTokenColors } from '../viewer/code-colors';
import { highlightLine } from '../viewer/highlight';

export interface CodeThumbProps {
  name: string;
  code: string;
}

/** The first lines of the file, highlighted, with a gutter, in an editor pane. */
export function CodeThumb({ name, code }: CodeThumbProps) {
  const lines = code.split('\n');
  return (
    <div
      className="absolute flex flex-col overflow-hidden rounded-tl-xl bg-canvas shadow-md"
      style={{ left: 44, top: 40, width: 512, height: 384 }}
    >
      <div className="flex h-10 shrink-0 items-end border-b border-line px-3">
        <span className="rounded-t-md border-x border-t border-line bg-surface px-3 py-1.5 text-sm text-fg-secondary">
          {name}
        </span>
      </div>
      <pre className="py-3 font-mono text-sm leading-6">
        {lines.map((line, i) => (
          <span key={i} className="flex">
            <span className="w-11 shrink-0 pr-3 text-right text-fg-faint tabular">{i + 1}</span>
            <span className="whitespace-pre">
              {highlightLine(line).map((token, j) => (
                <span key={j} className={codeTokenColors[token.kind]}>
                  {token.text}
                </span>
              ))}
            </span>
          </span>
        ))}
      </pre>
    </div>
  );
}
