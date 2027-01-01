import type { DiffHunk } from '@/domain';

/** One colored piece of a highlighted line. */
export interface SyntaxToken {
  content: string;
  color?: string;
}

/** Shiki theme pair; the diff follows the app's light/dark theme. High-contrast variants keep
 * tokens at AA on the tinted add/remove rows. */
export const SYNTAX_THEMES = {
  dark: 'github-dark-high-contrast',
  light: 'github-light-high-contrast',
} as const;
export type SyntaxTheme = keyof typeof SYNTAX_THEMES;

/**
 * Theme colours that miss AA on the tinted diff rows, drawn with an app token instead. Keys are
 * what Shiki emits (lower case): github-light-high-contrast's comment grey is 4.2:1 on the
 * changed-word highlight; the muted text token clears 4.5:1 there.
 */
const COLOR_OVERRIDES: Record<SyntaxTheme, Record<string, string>> = {
  dark: {},
  light: { '#66707b': 'var(--color-fg-muted)' },
};

/** A token's colour with this theme's overrides applied. */
export function syntaxColor(color: string | undefined, theme: SyntaxTheme): string | undefined {
  return color ? (COLOR_OVERRIDES[theme][color.toLowerCase()] ?? color) : color;
}

/** Our language names → Shiki grammar ids. Anything else renders as plain text. */
const GRAMMARS: Record<string, string> = {
  typescript: 'typescript',
  ts: 'typescript',
  tsx: 'tsx',
  javascript: 'javascript',
  js: 'javascript',
  jsx: 'jsx',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  markdown: 'markdown',
  md: 'markdown',
  css: 'css',
  shell: 'shellscript',
  bash: 'shellscript',
};

/** Grammar loaders, each its own lazy chunk. */
const LOADERS: Record<string, () => Promise<unknown>> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
};

/** Language from a file extension, for files whose diff does not name one. */
export function languageFromPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return GRAMMARS[ext] ? ext : 'text';
}

interface Highlighter {
  codeToTokensBase: (
    code: string,
    options: { lang: string; theme: string },
  ) => { content: string; color?: string }[][];
  loadLanguage: (...langs: unknown[]) => Promise<void>;
  getLoadedLanguages: () => string[];
}

let highlighter: Promise<Highlighter> | null = null;

/**
 * Loads Shiki on first use only; the diff renders as plain text until it arrives. Uses the
 * JavaScript regex engine: the renderer's CSP does not allow compiling WebAssembly.
 */
function getHighlighter(): Promise<Highlighter> {
  highlighter ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(
    ([core, engine]) =>
      core.createHighlighterCore({
        themes: [
          import('shiki/themes/github-dark-high-contrast.mjs'),
          import('shiki/themes/github-light-high-contrast.mjs'),
        ],
        langs: [],
        engine: engine.createJavaScriptRegexEngine(),
      }) as unknown as Promise<Highlighter>,
  );
  return highlighter;
}

/** Per hunk, per line index: the tokens of that line (undefined when not highlighted). */
export type HunkTokens = (SyntaxToken[] | undefined)[][];

// A path can be present in both indexes and change while the same tab is open.
const cache = new WeakMap<DiffHunk[], Map<string, HunkTokens>>();

/**
 * Highlights every line of a file's hunks. Each side (old = context + deletions, new = context +
 * additions) is highlighted as one block so multi-line constructs keep their colors.
 */
export async function highlightHunks(
  cacheKey: string,
  hunks: DiffHunk[],
  language: string,
  theme: SyntaxTheme,
): Promise<HunkTokens | null> {
  const grammar = GRAMMARS[language.toLowerCase()];
  if (!grammar) return null;
  const key = `${cacheKey}|${grammar}|${theme}`;
  const variants = cache.get(hunks) ?? new Map<string, HunkTokens>();
  const cached = variants.get(key);
  if (cached) return cached;

  const shiki = await getHighlighter();
  if (!shiki.getLoadedLanguages().includes(grammar)) {
    const loader = LOADERS[grammar];
    if (!loader) return null;
    await shiki.loadLanguage(await loader());
  }
  const options = { lang: grammar, theme: SYNTAX_THEMES[theme] };
  const tokenize = (code: string): SyntaxToken[][] =>
    shiki.codeToTokensBase(code, options).map((line) =>
      line.map((token) => ({
        content: token.content,
        color: syntaxColor(token.color, theme),
      })),
    );

  const result: HunkTokens = hunks.map((hunk) => {
    const oldSide = hunk.lines.filter((line) => line.kind !== 'add');
    const newSide = hunk.lines.filter((line) => line.kind !== 'del');
    const oldTokens = tokenize(oldSide.map((l) => l.content).join('\n'));
    const newTokens = tokenize(newSide.map((l) => l.content).join('\n'));
    let oldIndex = 0;
    let newIndex = 0;
    return hunk.lines.map((line) => {
      if (line.kind === 'del') return oldTokens[oldIndex++];
      if (line.kind === 'add') return newTokens[newIndex++];
      oldIndex++;
      return newTokens[newIndex++];
    });
  });
  variants.set(key, result);
  cache.set(hunks, variants);
  return result;
}
