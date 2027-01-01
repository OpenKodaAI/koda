/** Code blocks show line numbers above this many lines. */
export const LINE_NUMBERS_FROM = 7;
/** Code longer than this collapses… */
export const COLLAPSE_ABOVE = 24;
/** …to this many visible lines. */
export const COLLAPSED_LINES = 14;

export function splitLines(code: string): string[] {
  return code.replace(/\n$/, '').split('\n');
}

const labels: Record<string, string> = {
  typescript: 'TypeScript',
  ts: 'TypeScript',
  tsx: 'TSX',
  javascript: 'JavaScript',
  js: 'JavaScript',
  jsx: 'JSX',
  json: 'JSON',
  bash: 'Bash',
  sh: 'Shell',
  shell: 'Shell',
  css: 'CSS',
  html: 'HTML',
  markdown: 'Markdown',
  md: 'Markdown',
  yaml: 'YAML',
  yml: 'YAML',
  python: 'Python',
  py: 'Python',
  sql: 'SQL',
  go: 'Go',
  rust: 'Rust',
  diff: 'Diff',
  text: 'Text',
};

/** Human name of a language id: "typescript" → "TypeScript". */
export function languageLabel(language: string): string {
  const key = language.toLowerCase();
  return labels[key] ?? (key ? key.charAt(0).toUpperCase() + key.slice(1) : 'Text');
}
