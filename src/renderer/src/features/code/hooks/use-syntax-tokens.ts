import { useEffect, useState } from 'react';
import type { DiffFile } from '@/domain';
import { resolveTheme, usePreferences } from '@/shared/preferences';
import { highlightHunks, type HunkTokens } from '../lib/highlight';

/**
 * Shiki tokens for a diff file in the current theme. `null` until the highlighter has loaded
 * (and for unknown languages), so callers render plain text meanwhile.
 */
export function useSyntaxTokens(cacheKey: string, file: DiffFile): HunkTokens | null {
  const theme = resolveTheme(usePreferences((state) => state.theme));
  const key = `${cacheKey}|${theme}`;
  const [result, setResult] = useState<{ key: string; file?: DiffFile; tokens: HunkTokens | null }>(
    {
      key: '',
      tokens: null,
    },
  );

  useEffect(() => {
    let live = true;
    highlightHunks(cacheKey, file.hunks, file.language, theme).then(
      (tokens) => {
        if (live) setResult({ key, file, tokens });
      },
      () => {
        if (live) setResult({ key, file, tokens: null });
      },
    );
    return () => {
      live = false;
    };
  }, [key, cacheKey, file, theme]);

  return result.key === key && result.file === file ? result.tokens : null;
}
