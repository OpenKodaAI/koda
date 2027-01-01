import { useEffect, useState } from 'react';
import { cachedHighlight, highlight, type HighlightedLines } from './highlighter';

/** Highlighted lines for `code`, or undefined while Shiki loads (render plain text then). */
export function useHighlight(code: string, language: string): HighlightedLines | undefined {
  const [result, setResult] = useState<{ code: string; lines: HighlightedLines } | null>(null);

  useEffect(() => {
    let live = true;
    highlight(code, language).then(
      (lines) => {
        if (live && lines) setResult({ code, lines });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [code, language]);

  if (result?.code === code) return result.lines;
  return cachedHighlight(code, language);
}
