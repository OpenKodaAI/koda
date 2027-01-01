import { useTranslation } from 'react-i18next';
import { codeTokenColors } from './code-colors';
import { highlightLine } from './highlight';
import { ViewerBar } from './ViewerBar';

export interface CodeViewProps {
  code: string;
}

/** Highlighted code with line numbers. */
export function CodeView({ code }: CodeViewProps) {
  const { t } = useTranslation('agents');
  const lines = code.replace(/\n$/, '').split('\n');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewerBar>
        <span className="text-xs text-fg-muted">{t('viewer.lines', { count: lines.length })}</span>
      </ViewerBar>
      <pre className="min-h-0 flex-1 overflow-auto bg-canvas py-4 font-mono text-xs leading-5">
        <code>
          {lines.map((line, i) => (
            <span key={i} className="flex">
              <span
                aria-hidden
                className="w-12 shrink-0 pr-4 text-right text-fg-faint tabular select-none"
              >
                {i + 1}
              </span>
              <span className="pr-6 whitespace-pre">
                {highlightLine(line).map((token, j) => (
                  <span key={j} className={codeTokenColors[token.kind]}>
                    {token.text}
                  </span>
                ))}
              </span>
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
