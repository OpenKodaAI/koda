import type { HighlighterCore, LanguageRegistration } from 'shiki/core';

/** One highlighted token: text plus the CSS variables Shiki sets for both themes. */
export interface HighlightToken {
  content: string;
  style?: Record<string, string>;
}

export type HighlightedLines = HighlightToken[][];

type LangModule = { default: LanguageRegistration[] };

const loaders: Record<string, () => Promise<LangModule>> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
};

const aliases: Record<string, string> = {
  ts: 'typescript',
  js: 'javascript',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  yml: 'yaml',
  py: 'python',
  md: 'markdown',
  rs: 'rust',
};

/** Maps a fence or file language to one we can load, or null for plain text. */
export function resolveLanguage(language: string): string | null {
  const key = language.trim().toLowerCase();
  const resolved = aliases[key] ?? key;
  return resolved in loaders ? resolved : null;
}

export const THEMES = { light: 'vitesse-light', dark: 'vitesse-dark' } as const;

let highlighter: Promise<HighlighterCore> | null = null;
const loadedLanguages = new Map<string, Promise<void>>();
const cache = new Map<string, HighlightedLines>();

/** Created on first use; Shiki, its JS regex engine and the two themes load lazily. */
function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([
    import('shiki/core'),
    import('shiki/engine/javascript'),
    import('shiki/themes/vitesse-light.mjs'),
    import('shiki/themes/vitesse-dark.mjs'),
  ]).then(([core, engine, light, dark]) =>
    core.createHighlighterCore({
      themes: [light.default, dark.default],
      langs: [],
      engine: engine.createJavaScriptRegexEngine(),
    }),
  );
  return highlighter;
}

function cacheKey(code: string, language: string): string {
  return `${language}\u0000${code}`;
}

/** Synchronous lookup of an earlier result, so remounts never flash plain text. */
export function cachedHighlight(code: string, language: string): HighlightedLines | undefined {
  const lang = resolveLanguage(language);
  return lang ? cache.get(cacheKey(code, lang)) : undefined;
}

/** Tokens for both themes, or null when the language is unknown. */
export async function highlight(code: string, language: string): Promise<HighlightedLines | null> {
  const lang = resolveLanguage(language);
  if (!lang) return null;
  const key = cacheKey(code, lang);
  const hit = cache.get(key);
  if (hit) return hit;

  const core = await getHighlighter();
  let loading = loadedLanguages.get(lang);
  if (!loading) {
    loading = loaders[lang]!().then((module) => core.loadLanguage(...module.default));
    loadedLanguages.set(lang, loading);
  }
  await loading;

  const { tokens } = core.codeToTokens(code, { lang, themes: THEMES, defaultColor: false });
  const lines = tokens.map((line) =>
    line.map((token) => ({ content: token.content, style: token.htmlStyle })),
  );
  cache.set(key, lines);
  return lines;
}
